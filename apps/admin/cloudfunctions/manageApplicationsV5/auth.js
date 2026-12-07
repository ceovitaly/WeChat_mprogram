"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.COUNTER_ALLOWED_ACTIONS = void 0;
exports.getCallerStaff = getCallerStaff;
// Extracted verbatim from manageApplicationsV5/index.js (Stage 2 split).
// Authentication: caller resolution and the Counter action allow-list.
const runtime_1 = require("./runtime");
async function getCallerStaff(db) {
    const wxContext = runtime_1.cloud.getWXContext();
    const openid = wxContext.OPENID;
    if (!openid)
        return null;
    // Any duplicate OpenID mapping is ambiguous: fail closed until the admin
    // resolves it. Counter identity also requires a consumed invitation.
    const res = await db.collection('staff').where({ lastOpenid: openid }).limit(5).get();
    const rows = res.data || [];
    if (rows.length !== 1)
        return null;
    return rows[0].accessBlocked !== true && (rows[0].role === 'admin' || (rows[0].role === 'counter' && rows[0].identityBound === true))
        ? rows[0] : null;
}
exports.COUNTER_ALLOWED_ACTIONS = ['getAssignedEvent', 'getRegistrations', 'getPromoters', 'getEventPromoters', 'getPromoterGuests', 'markAttendance', 'uncheckGuest', 'issueCheckinToken', 'beginCounterSession', 'restoreCounterSession', 'heartbeatCounterSession', 'endCounterSession'];
