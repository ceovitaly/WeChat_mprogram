"use strict";
// @ts-nocheck — mechanical CommonJS source migration; retain runtime contracts.
const crypto = require('crypto');
const { eventHasEnded } = require('./core/eventTime');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const enforced = () => process.env.COUNTER_SESSION_ENFORCEMENT === 'ENFORCED';
async function optionalDoc(ref) {
    try {
        return await ref.get();
    }
    catch (e) {
        if (String(e && e.message || e).includes('does not exist'))
            return { data: null };
        throw e;
    }
}
const ended = ev => eventHasEnded(ev);
async function validate(db, caller, token, eventId) {
    if (!token || !token.venueId || !token.sessionId)
        return false;
    const read = await optionalDoc(db.collection('venues').doc(token.venueId));
    const venue = read && read.data;
    const session = venue && venue.counterSession;
    if (!session || session.idHash !== hash(token.sessionId) || session.staffId !== caller._id ||
        session.openid !== caller.lastOpenid || session.version !== (venue.passwordVersion || 0) ||
        session.eventId !== eventId)
        return false;
    const evRead = await optionalDoc(db.collection('events').doc(eventId));
    const ev = evRead && evRead.data;
    return !!(ev && ev.counterStaffId === caller._id && !ended(ev) &&
        (ev.venueId ? ev.venueId === venue._id : ev.venueName === venue.name));
}
async function checkIn(db, caller, token, registrationId, arrivedAt) {
    if (!token || typeof token.venueId !== 'string' || typeof token.sessionId !== 'string') {
        return { success: false, code: 'COUNTER_SESSION_INVALID', message: 'Session expired' };
    }
    const auditId = crypto.randomBytes(16).toString('hex');
    try {
        return await db.runTransaction(async (tx) => {
            const staff = (await tx.collection('staff').doc(caller._id).get()).data;
            if (!staff || staff.accessBlocked === true || staff.identityBound !== true ||
                staff.role !== 'counter' || staff.lastOpenid !== caller.lastOpenid)
                throw new Error('COUNTER_SESSION_INVALID');
            const reg = (await tx.collection('registrations').doc(registrationId).get()).data;
            if (!reg)
                throw new Error('COUNTER_SESSION_INVALID');
            const venue = (await tx.collection('venues').doc(token.venueId).get()).data;
            const session = venue && venue.counterSession;
            if (!session || session.idHash !== hash(token.sessionId) || session.staffId !== caller._id ||
                session.openid !== caller.lastOpenid || session.version !== (venue.passwordVersion || 0) ||
                session.eventId !== reg.eventId)
                throw new Error('COUNTER_SESSION_INVALID');
            const ev = (await tx.collection('events').doc(reg.eventId).get()).data;
            if (ended(ev) || ev.counterStaffId !== staff._id || (ev.venueId ? ev.venueId !== venue._id : ev.venueName !== venue.name))
                throw new Error('COUNTER_SESSION_INVALID');
            await tx.collection('venues').doc(venue._id).update({ data: { 'counterSession.guardAt': db.serverDate() } });
            await tx.collection('staff').doc(staff._id).update({ data: { counterSessionGuardAt: db.serverDate() } });
            await tx.collection('events').doc(reg.eventId).update({ data: { counterSessionGuardAt: db.serverDate() } });
            await tx.collection('registrations').doc(registrationId).update({ data: {
                    arrivedAt: reg.arrivedAt || arrivedAt, checkedInAt: reg.checkedInAt || db.serverDate()
                } });
            if (!reg.arrivedAt) {
                if ((await tx.collection('counter_session_history').doc(auditId).get()).data)
                    throw new Error('History collision');
                await tx.collection('counter_session_history').doc(auditId).set({ data: {
                        type: reg.scannedAt ? 'MANUAL_CHECKIN' : 'MANUAL_CHECKIN_NO_SCAN', at: db.serverDate(),
                        operationId: auditId, registrationId, guestId: reg.guestId || '',
                        reason: 'staff_manual_admission',
                        before: { arrivedAt: reg.arrivedAt || null, checkedInAt: reg.checkedInAt || null },
                        after: { arrivedAt: arrivedAt || '', checkedIn: true },
                        venueId: venue._id, venueName: venue.name || '', eventId: reg.eventId,
                        eventTitle: ev.title || reg.eventTitle || '', eventDate: ev.date || '',
                        actorId: caller._id, actorName: caller.name || '', actorRole: 'counter',
                        staffId: caller._id, staffName: caller.name || '', targetId: registrationId,
                        targetName: String(reg.guestName || '').slice(0, 160), sessionId: session.idHash,
                        result: 'success', details: { noScan: !reg.scannedAt }
                    } });
            }
            return { success: true, supersededEvents: [] };
        });
    }
    catch (e) {
        return { success: false, code: e.message === 'COUNTER_SESSION_INVALID' ? 'COUNTER_SESSION_INVALID' : 'COUNTER_OPERATION_RETRY',
            message: e.message === 'COUNTER_SESSION_INVALID' ? 'Session expired' : 'Operation could not be completed. Please retry.' };
    }
}
module.exports = { enforced, validate, checkIn };
