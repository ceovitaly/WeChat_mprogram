"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.REG_FIELDS = void 0;
exports.healGuestPhones = healGuestPhones;
// Extracted verbatim from manageApplicationsV5/index.js (Stage 2 split).
// Registration read model shared by list UIs and reports (field whitelist + phone self-heal).
// Maintenance scans use the bounded _id cursor in collectionScan.js.
// ─── Registration read model ────────────────────────────────────────────────
// Whitelist of registration fields served to list UIs (event-guests, counter
// work, promoter views). An explicit whitelist — not an "everything except the
// avatar" exclusion — caps row size permanently: fields added to registrations
// later can never silently push a 1000-row page back over the ~1MB
// callFunction reply cap.
exports.REG_FIELDS = {
    _id: true,
    _openid: true,
    guestName: true,
    guestPhone: true,
    promoCode: true,
    promoterId: true,
    promoterName: true,
    ticketType: true,
    ticketId: true,
    status: true,
    paid: true,
    paidAmountFen: true,
    eventTitle: true,
    eventDate: true,
    arrivedAt: true,
    checkedInAt: true,
    scannedAt: true
};
// Phone self-heal (invisible badge key — see utils/phoneMatch on the client).
// Rows written by the guest app before the guestPhone snapshot existed carry
// no phone; look up THOSE rows only in the guest profiles, and write the phone
// back onto the registration so this join shrinks to zero as legacy rows are
// healed — no manual migration run. Best-effort and isolated: on failure the
// list ships without phones (STAFF/PROMOTER badges degrade) instead of failing.
async function healGuestPhones(db, regs) {
    const legacy = regs.filter(r => !r.guestPhone && r._openid);
    if (legacy.length === 0)
        return {};
    const byOpenid = {};
    try {
        const openids = [...new Set(legacy.map(r => r._openid))];
        const BATCH = 500;
        const batches = [];
        for (let i = 0; i < openids.length; i += BATCH)
            batches.push(openids.slice(i, i + BATCH));
        const results = await Promise.all(batches.map(batch => db.collection('guests')
            .where({ _openid: db.command.in(batch) })
            .field({ _openid: true, phone: true })
            .limit(1000)
            .get()));
        results.forEach(res => (res.data || []).forEach(g => { if (g.phone)
            byOpenid[g._openid] = g.phone; }));
        await Promise.all(legacy.map(r => byOpenid[r._openid]
            ? db.collection('registrations').doc(r._id).update({ data: { guestPhone: byOpenid[r._openid] } }).catch(() => { })
            : null));
    }
    catch (e) { /* keep whatever was healed */ }
    return byOpenid;
}
