"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getAllGuests = getAllGuests;
exports.getGuestsPage = getGuestsPage;
exports.getPromoterGuestCounts = getPromoterGuestCounts;
exports.deleteGuest = deleteGuest;
exports.updateGuestPromoter = updateGuestPromoter;
// Extracted verbatim from manageApplicationsV5/index.js (Stage 2 split).
// Guest roster reads, promoter reassignment and profile removal.
const errors_1 = require("./errors");
// GET ALL GUESTS (from guests collection) — LEGACY BRIDGE.
// Ships the roster in ONE reply, which stopped fitting the ~1MB callFunction
// cap once the guest base passed a few thousand ("Load failed" on All
// Guests / Promoters). The paged replacement is getGuestsPage below; this
// action stays only for the published app until its upload and now returns
// at most the newest 2000 rows (comfortably under the cap), with hasMore
// flagging truncation.
async function getAllGuests(ctx) {
    const { db } = ctx;
    try {
        const BATCH = 1000;
        const MAX_ROWS = 2000;
        const data = [];
        const seen = new Set();
        let exhausted = false;
        for (let batch = 0; batch < 50 && data.length < MAX_ROWS; batch++) {
            const res = await db.collection('guests')
                .orderBy('createdAt', 'desc')
                .skip(batch * BATCH)
                .limit(BATCH)
                .field({
                _id: true,
                nickName: true,
                phone: true,
                promoCode: true,
                promoterId: true,
                promoterName: true,
                createdAt: true
            })
                .get();
            const page = res.data || [];
            page.forEach(g => {
                if (!seen.has(g._id)) {
                    seen.add(g._id);
                    data.push(g);
                }
            });
            if (page.length < BATCH) {
                exhausted = true;
                break;
            }
        }
        return {
            success: true,
            data,
            total: data.length,
            hasMore: !exhausted
        };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// GET GUESTS PAGE — the paged All-Guests read. Search (name OR phone,
// case-insensitive contains) and the promoter filter (by promoterId) run
// SERVER-side so they cover the whole roster, not just the loaded page;
// each reply carries one small page plus the filtered total. Fields stay
// whitelisted so a page's size is bounded no matter how the roster grows.
async function getGuestsPage(ctx) {
    const { db, event } = ctx;
    try {
        const _ = db.command;
        const OFFSET = Math.max(Number(event.offset) || 0, 0);
        const LIMIT = Math.min(Math.max(Number(event.limit) || 200, 1), 1000);
        const search = String(event.search || '').trim();
        // Escape regex metacharacters — user input must never become a pattern.
        const esc = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const conds = [];
        // Phone search: digits only, last 11 (CN mobile), so "+86 138…" and
        // "138…" hit the same rows without regex cost.
        const digits = search.replace(/\D/g, '').slice(-11);
        if (event.promoterId !== undefined && event.promoterId !== null) {
            conds.push({ promoterId: event.promoterId });
        }
        if (digits && digits === search.replace(/\D/g, '')) {
            conds.push(_.or([{ phone: db.RegExp({ regexp: digits, options: '' }) },
                { guestPhone: db.RegExp({ regexp: digits, options: '' }) }]));
        }
        else if (esc) {
            const re = db.RegExp({ regexp: esc, options: 'i' });
            conds.push(_.or([{ nickName: re }, { phone: re }, { guestName: re }]));
        }
        const where = conds.length === 0 ? {} : (conds.length === 1 ? conds[0] : _.and(conds));
        const [pageRes, countRes] = await Promise.all([
            db.collection('guests')
                .where(where)
                .orderBy('createdAt', 'desc')
                .skip(OFFSET)
                .limit(LIMIT)
                .field({
                _id: true,
                nickName: true,
                phone: true,
                promoCode: true,
                promoterId: true,
                promoterName: true,
                createdAt: true
            })
                .get(),
            db.collection('guests').where(where).count()
        ]);
        const data = pageRes.data || [];
        const total = (countRes && countRes.total) || 0;
        return { success: true, data, total, hasMore: OFFSET + data.length < total };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// GET PROMOTER GUEST COUNTS — per-promoter guest totals without shipping
// the roster: a promoterId/promoCode-only scan (tiny rows) walked in
// 1000-doc batches, counted server-side. counts keys on promoterId;
// codeCounts keys on the UPPER-cased promoCode for legacy rows written
// before promoterId was stored — the same matching the promoter page did
// client-side over the full roster.
async function getPromoterGuestCounts(ctx) {
    const { db } = ctx;
    try {
        const counts = {};
        const codeCounts = {};
        const BATCH = 1000;
        for (let offset = 0; offset < 100000; offset += BATCH) {
            const res = await db.collection('guests')
                .field({ promoterId: true, promoCode: true })
                .skip(offset)
                .limit(BATCH)
                .get();
            const docs = res.data || [];
            docs.forEach(g => {
                if (g.promoterId)
                    counts[g.promoterId] = (counts[g.promoterId] || 0) + 1;
                const code = (g.promoCode || '').toUpperCase();
                if (code)
                    codeCounts[code] = (codeCounts[code] || 0) + 1;
            });
            if (docs.length < BATCH)
                break;
        }
        return { success: true, counts, codeCounts };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// DELETE GUEST (admin-only) — removes a guest profile doc by _id. Per-event
// registrations are keyed by _openid, not by the guest doc, so history stays
// intact; only the roster entry disappears.
async function deleteGuest(ctx) {
    const { db, event } = ctx;
    const { id } = event;
    try {
        if (!id)
            return { success: false, message: 'No ID provided' };
        await db.collection('guests').doc(id).remove();
        return { success: true };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// UPDATE GUEST PROMOTER — reassigns the guest's promoter, and also rewrites the
// promoter snapshot stored on that guest's registrations for UPCOMING events only.
// Registrations carry their own promoterId/promoterName copied at signup time (the
// counter workspace reads them from there, not from guests), so without this the
// reassignment would never show up on the guest list. Past events are deliberately
// left untouched so historical attribution / commission stats stay intact.
async function updateGuestPromoter(ctx) {
    const { db, event } = ctx;
    try {
        const { guestId, promoterId, promoterName } = event;
        if (!guestId)
            return { success: false, message: 'No guestId' };
        let guestOpenid = '';
        try {
            const guestDoc = await db.collection('guests').doc(guestId).get();
            guestOpenid = (guestDoc.data && guestDoc.data._openid) || '';
        }
        catch (e) {
            guestOpenid = '';
        }
        // promoCode is the stable key the All Guests filter groups by, so it MUST move
        // with promoterId/promoterName or the guest stays grouped under the old promoter.
        // Looked up server-side from the promoters collection (never taken from the
        // client) so the three fields can't disagree. Unassignment clears all three.
        let promoCode = '';
        if (promoterId) {
            const target = await db.collection('promoters').doc(promoterId).get();
            promoCode = (target.data && target.data.promoCode) || '';
        }
        await db.collection('guests').doc(guestId).update({
            data: { promoterId: promoterId || '', promoterName: promoterName || '', promoCode }
        });
        // Isolated: a failure here must never fail the guest-level reassignment above.
        let updatedRegistrations = 0;
        if (guestOpenid) {
            try {
                const _ = db.command;
                const todayStr = new Date().toISOString().split('T')[0];
                const regRes = await db.collection('registrations').where({
                    _openid: guestOpenid,
                    eventDate: _.gte(todayStr)
                }).update({
                    // registrations carry their own promoCode snapshot (written by the guest
                    // app's register.js / event-detail.js signup paths), so it cascades too.
                    data: { promoterId: promoterId || '', promoterName: promoterName || '', promoCode }
                });
                updatedRegistrations = (regRes.stats && regRes.stats.updated) || 0;
            }
            catch (e) {
                console.error('updateGuestPromoter: registrations update failed', e);
                updatedRegistrations = 0;
            }
        }
        return { success: true, updatedRegistrations };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
