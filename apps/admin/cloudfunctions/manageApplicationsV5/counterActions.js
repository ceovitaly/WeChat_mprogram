"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.getAssignedEvent = getAssignedEvent;
exports.begin = begin;
exports.prepareVenue = prepareVenue;
exports.heartbeat = heartbeat;
exports.restore = restore;
exports.end = end;
exports.venueSession = venueSession;
exports.enforceScope = enforceScope;
exports.issueCheckinToken = issueCheckinToken;
exports.markAttendance = markAttendance;
const geofence = __importStar(require("./geofence"));
const counterSession = __importStar(require("./counterSession"));
const eventTime_1 = require("./core/eventTime");
const checkinTokens_1 = require("./checkinTokens");
const errors_1 = require("./errors");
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
async function getAssignedEvent(ctx) {
    const { db, caller, event } = ctx;
    const { status } = event;
    if (caller.role !== 'counter')
        return { success: false, message: 'Forbidden' };
    try {
        const found = await db.collection('events').where({ counterStaffId: caller._id, status: 'active' }).limit(20).get();
        if (!found || !Array.isArray(found.data) || found.data.length >= 20)
            return { success: false, code: 'EVENT_ASSIGNMENT_UNAVAILABLE', message: 'Cannot verify assigned events' };
        const active = found.data.filter(ev => !(0, eventTime_1.eventHasEnded)(ev));
        const now = Date.now();
        const current = active.filter(ev => { const slot = (0, eventTime_1.eventRange)(ev); return slot && slot.start <= now && now < slot.end; });
        if (current.length > 1)
            return { success: false, code: 'EVENT_ASSIGNMENT_UNAVAILABLE', message: 'Overlapping assigned events' };
        const ev = current[0] || active.sort((a, b) => (0, eventTime_1.eventRange)(a).start - (0, eventTime_1.eventRange)(b).start)[0];
        if (!ev)
            return { success: false, code: 'EVENT_ASSIGNMENT_UNAVAILABLE', message: 'Ask your administrator to assign an active event' };
        const venue = (await db.collection('venues').doc(ev.venueId).get()).data;
        if (!venue)
            return { success: false, code: 'EVENT_ASSIGNMENT_UNAVAILABLE', message: 'Assigned venue unavailable' };
        return { success: true, event: { _id: ev._id, title: ev.title, date: ev.date,
                startTime: ev.startTime, endTime: ev.endTime, venueId: ev.venueId, venueName: ev.venueName },
            venue: { _id: venue._id, name: venue.name,
                geolocationVerification: geofence.isEnabled(venue) } };
    }
    catch (_) {
        return { success: false, code: 'EVENT_ASSIGNMENT_UNAVAILABLE', message: 'Assigned event unavailable' };
    }
}
async function begin(ctx) {
    const { db, caller, event } = ctx;
    const { eventId } = event;
    return counterSession.begin(db, caller, event.password, event.eventId, event.location);
}
async function prepareVenue(ctx) {
    const { event } = ctx;
    return { success: false, code: 'EVENT_UNASSIGNED', message: 'Use your assigned event' };
}
async function heartbeat(ctx) {
    const { db, caller, event } = ctx;
    const { eventId } = event;
    const valid = await counterSession.validate(db, caller, event.counterSession, event.eventId, true);
    return valid.success ? { success: true } : valid;
}
async function restore(ctx) {
    const { db, caller, event } = ctx;
    if (caller.role !== 'counter')
        return counterSession.result('COUNTER_SESSION_INVALID', 'Session expired');
    const valid = await counterSession.validate(db, caller, event.counterSession);
    if (!valid.success)
        return valid;
    const ev = valid.event;
    return { success: true, venue: { _id: valid.venue._id, name: valid.venue.name },
        event: { _id: ev._id, title: ev.title, date: ev.date, startTime: ev.startTime,
            endTime: ev.endTime, venueId: ev.venueId, venueName: ev.venueName,
            partyCapacity: ev.partyCapacity, afterPartyCapacity: ev.afterPartyCapacity,
            lateAfterPartyCapacity: ev.lateAfterPartyCapacity } };
}
async function end(ctx) {
    const { db, caller, event } = ctx;
    return counterSession.release(db, caller, event.counterSession);
}
async function venueSession(ctx) {
    const { db, caller, event } = ctx;
    const { action, id, eventId } = event;
    if (caller.role !== 'admin' || !id)
        return { success: false, message: 'Forbidden' };
    const doc = await db.collection('venues').doc(id).get().catch(() => null);
    const venue = doc && doc.data;
    if (!venue)
        return { success: false, message: 'Venue not found' };
    const current = venue.counterSession;
    const sessionEvent = current && current.eventId &&
        await db.collection('events').doc(current.eventId).get().catch(() => null);
    if (action === 'getCounterSession')
        return { success: true, session: current &&
                current.version === (venue.passwordVersion || 0) && sessionEvent && !(0, eventTime_1.eventHasEnded)(sessionEvent.data)
                ? { staffName: current.staffName, startedAt: current.startedAt, lastActiveAt: current.lastActiveAt,
                    eventTitle: current.eventTitle, eventId: current.eventId } : null };
    if (current) {
        const auditId = require('crypto').randomBytes(16).toString('hex');
        try {
            return await db.runTransaction(async (tx) => {
                const live = (await tx.collection('venues').doc(id).get()).data;
                if (!live || !live.counterSession || live.counterSession.idHash !== current.idHash)
                    throw new Error('Session changed; refresh');
                await tx.collection('venues').doc(id).update({ data: { counterSession: db.command.remove() } });
                await tx.collection('counter_session_history').doc(auditId).set({ data: counterSession.auditData(db, 'COUNTER_FORCE_LOGOUT', live, null, { adminId: caller._id, adminName: caller.name,
                        eventId: current.eventId, eventTitle: current.eventTitle, sessionId: current.idHash,
                        reason: 'admin', result: 'success' }) });
                return { success: true };
            });
        }
        catch (_) {
            return { success: false, message: 'Session changed or history unavailable; refresh' };
        }
    }
    return { success: true };
}
async function enforceScope(ctx) {
    const { db, caller, event } = ctx;
    const { action, eventId } = event;
    {
        const scopeEventId = event.eventId || null;
        const valid = await counterSession.validate(db, caller, event.counterSession, scopeEventId);
        if (!valid.success)
            return valid;
        if (action === 'getRegistrations' && event.eventId !== valid.session.eventId)
            return counterSession.result('COUNTER_SESSION_INVALID', 'Session expired');
        if (action === 'getEvents' && event.venueName !== valid.venue.name)
            return counterSession.result('COUNTER_SESSION_INVALID', 'Session expired');
        if (['uncheckGuest'].includes(action)) {
            const reg = await db.collection('registrations').doc(event.registrationId).get().catch(() => null);
            if (!reg || !reg.data || reg.data.eventId !== valid.session.eventId)
                return counterSession.result('COUNTER_SESSION_INVALID', 'Session expired');
        }
    }
}
// ISSUE CHECK-IN TOKEN — called by the counter's QR overlay. The token binds
// ONE event (the one the counter is working, identified by the event doc
// existing — no venue cross-check needed, the workspace is already inside
// the venue session) and expires in CHECKIN_TTL_SEC. Guests scan it, the
// guest app validates via clientAuth — see the shared-secret note above.
async function issueCheckinToken(ctx) {
    const { db, event } = ctx;
    const { eventId } = event;
    try {
        if (!eventId)
            return { success: false, message: 'No eventId' };
        // Confirm the event exists (and echo its title for the overlay header).
        const evRes = await db.collection('events').doc(eventId).get().catch(() => null);
        if (!evRes || !evRes.data)
            return { success: false, message: 'Event not found' };
        const exp = Math.floor(Date.now() / 1000) + CHECKIN_TTL_SEC;
        return {
            success: true,
            token: (0, checkinTokens_1.createToken)(eventId, exp),
            expiresAt: exp,
            ttl: CHECKIN_TTL_SEC,
            eventTitle: evRes.data.title || ''
        };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// MARK ATTENDANCE — unified staff/promoter "physically present at this event" toggle,
// used by the counter's guest-list view. Read-then-write (not db.command.push/pull)
// deliberately, to avoid edge cases with a field that may not exist yet on older docs.
async function markAttendance(ctx) {
    const { db, caller, event } = ctx;
    const { id } = event;
    try {
        const { targetType, targetId, eventId, present } = event;
        if (!targetType || !targetId || !eventId)
            return { success: false, message: 'Missing params' };
        const collectionName = targetType === 'staff' ? 'staff' : 'promoters';
        const fieldName = targetType === 'staff' ? 'workedEventIds' : 'attendedEventIds';
        if (caller.role === 'counter' && event.counterSession) {
            return counterSession.mutate(db, caller, event.counterSession, eventId, async (tx) => {
                const row = (await tx.collection(collectionName).doc(targetId).get()).data;
                if (!row)
                    throw new Error('Target not found');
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
        }
        else {
            next = current.filter(id => id !== eventId);
        }
        await db.collection(collectionName).doc(targetId).update({ data: { [fieldName]: next } });
        return { success: true };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
