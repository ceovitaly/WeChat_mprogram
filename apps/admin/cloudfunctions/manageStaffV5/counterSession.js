"use strict";
// @ts-nocheck — mechanical CommonJS source migration; retain runtime contracts.
const crypto = require('crypto');
const { eventHasEnded } = require('./core/eventTime');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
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
async function valid(db, caller, token) {
    if (!token || !token.venueId || !token.sessionId)
        return false;
    const read = await optionalDoc(db.collection('venues').doc(token.venueId));
    const venue = read && read.data;
    const session = venue && venue.counterSession;
    if (!session || session.idHash !== hash(token.sessionId) || session.staffId !== caller._id ||
        session.openid !== caller.lastOpenid || session.version !== (venue.passwordVersion || 0))
        return false;
    const event = await optionalDoc(db.collection('events').doc(session.eventId));
    const ev = event && event.data;
    if (!ev || ev.counterStaffId !== caller._id || eventHasEnded(ev))
        return false;
    return ev.venueId ? ev.venueId === venue._id : ev.venueName === venue.name;
}
module.exports = { valid };
