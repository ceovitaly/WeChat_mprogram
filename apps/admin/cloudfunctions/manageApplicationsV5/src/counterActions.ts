// Extracted verbatim from manageApplicationsV5/index.js (Stage 2 split).
// Counter workspace actions: assigned event, session lifecycle, scope gate,
// check-in token issuance and attendance marks.
import crypto = require('crypto');
import * as geofence from './geofence';
import * as counterSession from './counterSession';
import { eventRange, eventHasEnded } from './core/eventTime';
import { createToken as createCheckinToken } from './checkinTokens';
import { exposed, safeError } from './errors';
import type { ActionContext } from './types';
// ─── Door check-in tokens ───────────────────────────────────────────────────
// Stateless anti-fraud tokens for the counter-screen QR (guest scans → scan is
// recorded on their registration → counter still taps the check-in). The token
// is `eventId.exp.sig` where sig = HMAC(eventId.exp, SECRET) truncated. No
// storage: rotation every 20s costs zero DB writes, expiry kills replays, and
// the signature stops anyone minting tokens for an event they're not working.
// CHECKIN_SECRET is injected into both cloud functions as an environment
// variable. It must be the same value in manageApplications and clientAuth.
// One code per counter tap (manual refresh); 20s display window, per spec —
// expiry kills replays/screenshots.
const CHECKIN_TTL_SEC = 20;
export async function getAssignedEvent(ctx: ActionContext): Promise<any> {
  const { db, caller, event } = ctx;
  const { status } = event;
  if (caller.role !== 'counter') return { success: false, message: 'Forbidden' };
  try {
    const found = await db.collection('events').where({ counterStaffId: caller._id, status: 'active' }).limit(20).get();
    if (!found || !Array.isArray(found.data) || found.data.length >= 20)
      return { success: false, code: 'EVENT_ASSIGNMENT_UNAVAILABLE', message: 'Cannot verify assigned events' };
    const active = found.data.filter(ev => !eventHasEnded(ev));
    const now = Date.now();
    const current = active.filter(ev => { const slot = eventRange(ev); return slot && slot.start <= now && now < slot.end; });
    if (current.length > 1) return { success: false, code: 'EVENT_ASSIGNMENT_UNAVAILABLE', message: 'Overlapping assigned events' };
    const ev = current[0] || active.sort((a, b) => eventRange(a).start - eventRange(b).start)[0];
    if (!ev) return { success: false, code: 'EVENT_ASSIGNMENT_UNAVAILABLE', message: 'Ask your administrator to assign an active event' };
    const venue = (await db.collection('venues').doc(ev.venueId).get()).data;
    if (!venue) return { success: false, code: 'EVENT_ASSIGNMENT_UNAVAILABLE', message: 'Assigned venue unavailable' };
    return { success: true, event: { _id: ev._id, title: ev.title, date: ev.date,
      startTime: ev.startTime, endTime: ev.endTime, venueId: ev.venueId, venueName: ev.venueName },
      venue: { _id: venue._id, name: venue.name,
        geolocationVerification: geofence.isEnabled(venue) } };
  } catch (_) { return { success: false, code: 'EVENT_ASSIGNMENT_UNAVAILABLE', message: 'Assigned event unavailable' }; }
}
export async function begin(ctx: ActionContext): Promise<any> {
  const { db, caller, event } = ctx;
  const { eventId } = event;
  return counterSession.begin(db, caller, event.password, event.eventId, event.location);
}
export async function prepareVenue(ctx: ActionContext): Promise<any> {
  const { event } = ctx;
  return { success: false, code: 'EVENT_UNASSIGNED', message: 'Use your assigned event' };
}
export async function heartbeat(ctx: ActionContext): Promise<any> {
  const { db, caller, event } = ctx;
  const { eventId } = event;
  const valid = await counterSession.validate(db, caller, event.counterSession, event.eventId, true);
  return valid.success ? { success: true } : valid;
}
export async function restore(ctx: ActionContext): Promise<any> {
  const { db, caller, event } = ctx;
  if (caller.role !== 'counter') return counterSession.result('COUNTER_SESSION_INVALID', 'Session expired');
  const valid = await counterSession.validate(db, caller, event.counterSession);
  if (!valid.success) return valid;
  const ev = valid.event;
  return { success: true, venue: { _id: valid.venue._id, name: valid.venue.name },
    event: { _id: ev._id, title: ev.title, date: ev.date, startTime: ev.startTime,
      endTime: ev.endTime, venueId: ev.venueId, venueName: ev.venueName,
      partyCapacity: ev.partyCapacity, afterPartyCapacity: ev.afterPartyCapacity,
      lateAfterPartyCapacity: ev.lateAfterPartyCapacity } };
}
export async function end(ctx: ActionContext): Promise<any> {
  const { db, caller, event } = ctx;
  return counterSession.release(db, caller, event.counterSession);
}
export async function venueSession(ctx: ActionContext): Promise<any> {
  const { db, caller, event } = ctx;
  const { action, id, eventId } = event;
  if (caller.role !== 'admin' || !id) return { success: false, message: 'Forbidden' };
  const doc = await db.collection('venues').doc(id).get().catch(() => null);
  const venue = doc && doc.data;
  if (!venue) return { success: false, message: 'Venue not found' };
  const current = venue.counterSession;
  const sessionEvent = current && current.eventId &&
    await db.collection('events').doc(current.eventId).get().catch(() => null);
  if (action === 'getCounterSession') return { success: true, session: current &&
    current.version === (venue.passwordVersion || 0) && sessionEvent && !eventHasEnded(sessionEvent.data)
    ? { staffName: current.staffName, startedAt: current.startedAt, lastActiveAt: current.lastActiveAt,
        eventTitle: current.eventTitle, eventId: current.eventId } : null };
  if (current) {
    const auditId = require('crypto').randomBytes(16).toString('hex');
    try {
      return await db.runTransaction(async tx => {
        const live = (await tx.collection('venues').doc(id).get()).data;
        if (!live || !live.counterSession || live.counterSession.idHash !== current.idHash) throw new Error('Session changed; refresh');
        await tx.collection('venues').doc(id).update({ data: { counterSession: db.command.remove() } });
        await tx.collection('counter_session_history').doc(auditId).set({ data:
          counterSession.auditData(db, 'COUNTER_FORCE_LOGOUT', live, null, { adminId: caller._id, adminName: caller.name,
            eventId: current.eventId, eventTitle: current.eventTitle, sessionId: current.idHash,
            reason: 'admin', result: 'success' }) });
        return { success: true };
      });
    } catch (_) { return { success: false, message: 'Session changed or history unavailable; refresh' }; }
  }
  return { success: true };
}
export async function enforceScope(ctx: ActionContext): Promise<any> {
  const { db, caller, event } = ctx;
  const { action, eventId } = event;
  {
    const scopeEventId = event.eventId || null;
    const valid = await counterSession.validate(db, caller, event.counterSession, scopeEventId);
    if (!valid.success) return valid;
    if (action === 'getRegistrations' && event.eventId !== valid.session.eventId) return counterSession.result('COUNTER_SESSION_INVALID', 'Session expired');
    if (action === 'getEvents' && event.venueName !== valid.venue.name) return counterSession.result('COUNTER_SESSION_INVALID', 'Session expired');
    if (['uncheckGuest'].includes(action)) {
      const reg = await db.collection('registrations').doc(event.registrationId).get().catch(() => null);
      if (!reg || !reg.data || reg.data.eventId !== valid.session.eventId) return counterSession.result('COUNTER_SESSION_INVALID', 'Session expired');
    }
  }
}
// ISSUE CHECK-IN TOKEN — called by the counter's QR overlay. The token binds
// ONE event (the one the counter is working, identified by the event doc
// existing — no venue cross-check needed, the workspace is already inside
// the venue session) and expires in CHECKIN_TTL_SEC. Guests scan it, the
// guest app validates via clientAuth — see the shared-secret note above.
export async function issueCheckinToken(ctx: ActionContext): Promise<any> {
  const { db, event } = ctx;
  const { eventId } = event;
  try {
    if (!eventId) return { success: false, message: 'No eventId' };
    // Confirm the event exists (and echo its title for the overlay header).
    const evRes = await db.collection('events').doc(eventId).get().catch(() => null);
    if (!evRes || !evRes.data) return { success: false, message: 'Event not found' };
    const exp = Math.floor(Date.now() / 1000) + CHECKIN_TTL_SEC;
    return {
      success: true,
      token: createCheckinToken(eventId, exp),
      expiresAt: exp,
      ttl: CHECKIN_TTL_SEC,
      eventTitle: evRes.data.title || ''
    };
  } catch (e) {
    return safeError(e);
  }
}
// MARK ATTENDANCE — unified staff/promoter "physically present at this event" toggle,
// used by the counter's guest-list view. Read-then-write (not db.command.push/pull)
// deliberately, to avoid edge cases with a field that may not exist yet on older docs.
export async function markAttendance(ctx: ActionContext): Promise<any> {
  const { db, caller, event } = ctx;
  const { id } = event;
  try {
    const { targetType, targetId, eventId, present } = event;
    if (!targetType || !targetId || !eventId) return { success: false, message: 'Missing params' };
    const collectionName = targetType === 'staff' ? 'staff' : 'promoters';
    const fieldName = targetType === 'staff' ? 'workedEventIds' : 'attendedEventIds';
    if (caller.role === 'counter' && event.counterSession) {
      return counterSession.mutate(db, caller, event.counterSession, eventId, async tx => {
        const row = (await tx.collection(collectionName).doc(targetId).get()).data;
        if (!row) throw new Error('Target not found');
        const currentIds = row[fieldName] || [];
        const nextIds = present ? (currentIds.includes(eventId) ? currentIds : [...currentIds, eventId])
          : currentIds.filter(value => value !== eventId);
        await tx.collection(collectionName).doc(targetId).update({ data: { [fieldName]: nextIds } });
        return { success: true };
      });
    }
    const doc = await db.collection(collectionName).doc(targetId).get();
    const current = (doc.data && doc.data[fieldName]) || [];
    let next;
    if (present) {
      next = current.includes(eventId) ? current : [...current, eventId];
    } else {
      next = current.filter(id => id !== eventId);
    }
    await db.collection(collectionName).doc(targetId).update({ data: { [fieldName]: next } });
    return { success: true };
  } catch (e) {
    return safeError(e);
  }
}
