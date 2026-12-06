"use strict";
// @ts-nocheck — mechanical CommonJS source migration; retain runtime contracts.
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const counterSession = require('./counterSession');
const crypto = require('crypto');
async function getCallerStaff(db) {
    const wxContext = cloud.getWXContext();
    const openid = wxContext.OPENID;
    if (!openid)
        return null;
    const res = await db.collection('staff').where({ lastOpenid: openid }).limit(2).get();
    const member = (res.data && res.data.length === 1) ? res.data[0] : null;
    return member && (member.role !== 'counter' || member.identityBound === true) ? member : null;
}
exports.main = async (event) => {
    const { registrationId, arrivedAt } = event;
    const caller = await getCallerStaff(db);
    if (!caller) {
        return { success: false, message: 'Unauthorized' };
    }
    try {
        const regRes = await db.collection('registrations').doc(registrationId).get();
        const reg = regRes && regRes.data;
        if (!reg)
            return { success: false, message: 'Registration not found' };
        if (caller.role === 'counter' &&
            !(await counterSession.validate(db, caller, event.counterSession, reg.eventId))) {
            return { success: false, code: 'COUNTER_SESSION_INVALID', message: 'Session expired' };
        }
        if (caller.role === 'counter' && event.counterSession) {
            return counterSession.checkIn(db, caller, event.counterSession, registrationId, arrivedAt);
        }
        if (caller.role !== 'admin')
            return { success: false, message: 'Forbidden' };
        const auditId = crypto.randomBytes(16).toString('hex');
        await db.runTransaction(async (tx) => {
            const current = (await tx.collection('registrations').doc(registrationId).get()).data;
            if (!current || current.eventId !== reg.eventId)
                throw new Error('Registration changed');
            if (current.arrivedAt)
                return;
            const ev = (await tx.collection('events').doc(current.eventId).get()).data;
            if (!ev || ev.deleting)
                throw new Error('Event unavailable');
            const staff = (await tx.collection('staff').doc(caller._id).get()).data;
            if (!staff || staff.role !== 'admin' || staff.lastOpenid !== caller.lastOpenid)
                throw new Error('Unauthorized');
            if ((await tx.collection('counter_session_history').doc(auditId).get()).data)
                throw new Error('History collision');
            await tx.collection('registrations').doc(registrationId).update({ data: {
                    arrivedAt: arrivedAt || '', checkedInAt: db.serverDate()
                } });
            await tx.collection('counter_session_history').doc(auditId).set({ data: {
                    operationId: auditId, type: 'MANUAL_CHECKIN', at: db.serverDate(),
                    eventId: current.eventId, eventTitle: ev.title || current.eventTitle || '',
                    venueId: ev.venueId || '', venueName: ev.venueName || '',
                    registrationId, guestId: current.guestId || '', actorId: staff._id,
                    actorName: staff.name || '', actorRole: 'admin', result: 'success', reason: 'admin_manual_checkin',
                    before: { arrivedAt: current.arrivedAt || null, checkedInAt: current.checkedInAt || null },
                    after: { arrivedAt: arrivedAt || '', checkedIn: true }, targetId: registrationId,
                    targetName: String(current.guestName || '').slice(0, 160)
                } });
            if (ev.isClosed)
                await tx.collection('events').doc(current.eventId).update({ data: { activityArchived: false } });
        });
        // Mark this registration only. Switching events is handled at booking,
        // never by scanning the guest's history or clearing other arrival marks.
        return { success: true, supersededEvents: [] };
    }
    catch (e) {
        return { success: false, error: e.message };
    }
};
