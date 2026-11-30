'use strict';
const crypto = require('crypto');
const geofence = require('./geofence');
const { isFreeRegistration, eventHasFinished } = require('./freeRegistrationPolicy');

const CONTINUOUS_GAP_MS = 2 * 60 * 1000;
const REVOCATION_MS = 15 * 60 * 1000;
function ms(value) {
  const raw = value && value.$date !== undefined ? value.$date : value;
  const n = new Date(raw || 0).getTime();
  return Number.isFinite(n) ? n : 0;
}
async function registration(db, openid, eventId) {
  const res = await db.collection('registrations').where({ eventId, _openid: openid }).limit(1).get();
  return res && res.data && res.data[0];
}
async function state(db, openid, eventId) {
  if (typeof eventId !== 'string' || !eventId || !openid) return { success: false, message: 'Forbidden' };
  const reg = await registration(db, openid, eventId);
  if (!reg) return { success: false, message: 'Registration not found' };
  const ev = (await db.collection('events').doc(eventId).get()).data;
  if (!ev || ev.deleting || eventHasFinished(ev, Date.now())) return { success: true, geofence: null, state: 'unknown' };
  const venue = ev.venueId ? (await db.collection('venues').doc(ev.venueId).get()).data : null;
  return { success: true, geofence: geofence.publicConfig(venue),
    state: (reg.guestGeofence && reg.guestGeofence.state) || 'inside', revoked: !!reg.freeEntryRevokedAt };
}
async function report(db, openid, eventId, location) {
  if (typeof eventId !== 'string' || !eventId || !openid) return { success: false, message: 'Forbidden' };
  const reg = await registration(db, openid, eventId);
  if (!reg || !reg.arrivedAt) return { success: false, message: 'No current arrival' };
  const auditId = crypto.randomBytes(16).toString('hex');
  try {
    return await db.runTransaction(async tx => {
      const current = (await tx.collection('registrations').doc(reg._id).get()).data;
      if (!current || current._openid !== openid || current.eventId !== eventId || !current.arrivedAt) throw new Error('Registration changed');
      const ev = (await tx.collection('events').doc(eventId).get()).data;
      if (!ev || ev.deleting || eventHasFinished(ev, Date.now())) return { success: true, stopped: true };
      const venue = ev.venueId ? (await tx.collection('venues').doc(ev.venueId).get()).data : null;
      if (!venue || !geofence.isEnabled(venue)) return { success: true, stopped: true };
      if (current.freeEntryRevokedAt) return { success: true, stopped: true, revoked: true };
      const result = geofence.verify(venue, location);
      if (!result.ok && result.code !== 'GEOFENCE_OUTSIDE') return { success: false, code: result.code, message: 'Location unavailable' };
      const observed = result.code === 'GEOFENCE_OUTSIDE' ? 'outside' : 'inside';
      const now = Date.now();
      const old = current.guestGeofence || {};
      const last = ms(old.lastConfirmedAt);
      const continuous = observed === 'outside' && old.state === 'outside' && last && now - last <= CONTINUOUS_GAP_MS;
      const since = continuous ? ms(old.outsideSince) || now : now;
      const revoke = !!(continuous && now - since >= REVOCATION_MS && isFreeRegistration(current));
      const next = { state: observed, lastConfirmedAt: db.serverDate(),
        outsideSince: observed === 'outside' ? new Date(since) : null };
      if (observed === old.state && !revoke && last && now - last < 45000) return { success: true, state: observed };
      await tx.collection('registrations').doc(current._id).update({ data: {
        guestGeofence: next,
        ...(revoke ? { freeEntryRevokedAt: db.serverDate(), freeVisitRetainedAt: current.checkedInAt || db.serverDate() } : {})
      } });
      await tx.collection('events').doc(eventId).update({ data: { geofenceGuardAt: db.serverDate() } });
      if (observed !== old.state || revoke) {
        if ((await tx.collection('counter_session_history').doc(auditId).get()).data) throw new Error('History collision');
        await tx.collection('counter_session_history').doc(auditId).set({ data: {
          operationId: auditId, at: db.serverDate(),
          type: revoke ? 'FREE_ENTRY_GEOFENCE_REVOKED' : observed === 'outside' ? 'GUEST_LEFT_GEOFENCE' : 'GUEST_RETURNED_GEOFENCE',
          eventId, eventTitle: ev.title || current.eventTitle || '', venueId: venue._id, venueName: venue.name || '',
          registrationId: current._id, guestId: current.guestId || '', actorRole: 'guest',
          actorId: crypto.createHash('sha256').update(openid).digest('hex'),
          targetId: current._id, targetName: String(current.guestName || '').slice(0, 160),
          result: 'success', reason: revoke ? 'confirmed_outside_15_minutes' : 'confirmed_geofence_transition',
          before: { state: old.state || 'unknown', freeEntryRevoked: !!current.freeEntryRevokedAt },
          after: { state: observed, freeEntryRevoked: revoke }
        } });
      }
      return { success: true, state: observed, revoked: revoke, stopped: revoke };
    });
  } catch (_) {
    return { success: false, message: 'Geofence status unavailable. Please retry.' };
  }
}
module.exports = { state, report };
