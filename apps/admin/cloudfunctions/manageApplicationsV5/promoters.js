"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getPromoters = getPromoters;
exports.updatePromoterStatus = updatePromoterStatus;
exports.updatePromoter = updatePromoter;
exports.deletePromoter = deletePromoter;
exports.createPromoter = createPromoter;
// Extracted verbatim from manageApplicationsV5/index.js (Stage 2 split).
// Promoter CRUD with denormalized-name cascade.
const errors_1 = require("./errors");
// GET PROMOTERS
async function getPromoters(ctx) {
    const { db } = ctx;
    try {
        // Explicit limit: an unbounded .get() silently caps the result set, which
        // truncated the "Change Promoter" sheet to the first handful of promoters.
        // The limit is what makes this return the full roster.
        const res = await db.collection('promoters').orderBy('createdAt', 'desc').limit(1000).get();
        return { success: true, data: res.data };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// UPDATE PROMOTER STATUS
async function updatePromoterStatus(ctx) {
    const { db, event } = ctx;
    const { id, status } = event;
    try {
        await db.collection('promoters').doc(id).update({
            data: { status, updatedAt: db.serverDate() }
        });
        return { success: true };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// UPDATE PROMOTER (name and/or code and/or phone)
async function updatePromoter(ctx) {
    const { db, event } = ctx;
    const { action, id } = event;
    try {
        const { name, promoCode, phone } = event;
        if (!name && !promoCode && phone === undefined)
            return { success: false, message: 'Nothing to update' };
        if (promoCode) {
            const existing = await db.collection('promoters').where({ promoCode }).get();
            const taken = existing.data.filter(p => p._id !== id);
            if (taken.length > 0)
                return { success: false, message: 'Promo code already taken' };
        }
        // Read the current doc first so we know whether the name ACTUALLY changed —
        // no rename (or no name in the payload) means no cascade and no wasted writes.
        let oldName = '';
        try {
            const current = await db.collection('promoters').doc(id).get();
            oldName = (current.data && current.data.name) || '';
        }
        catch (e) {
            oldName = '';
        }
        const renamed = !!name && name !== oldName;
        const data = { updatedAt: db.serverDate() };
        if (name)
            data.name = name;
        if (promoCode)
            data.promoCode = promoCode;
        if (phone !== undefined)
            data.phone = phone;
        await db.collection('promoters').doc(id).update({ data });
        // CASCADE THE RENAME — promoterName is denormalized into guests and
        // registrations, and every grouping/count in the admin + counter UI compares
        // that STRING (work.js, guests.js, event-guests.js). Left alone, a rename
        // splits the promoter's guest group in two and breaks the event report's
        // invited-guest counts.
        //
        // ALL history is rewritten here, closed/past events included: a rename means
        // the same person changed their name, so every record should carry one
        // consistent name. This deliberately differs from updateGuestPromoter below,
        // which only rewrites UPCOMING events — that action REASSIGNS a guest to a
        // DIFFERENT promoter, so rewriting history there would falsify past
        // attribution. Same-person rename vs. different-person reassignment.
        //
        // Isolated: a failure here must never fail the promoters-doc rename above.
        let updatedGuests = 0;
        let updatedRegistrations = 0;
        if (renamed) {
            const _ = db.command;
            // .where().update() writes at most 1000 docs per call and registrations can
            // be far larger. Selecting on "promoterName is not yet the new name" means
            // every pass shrinks its own match set, so looping until stats.updated is 0
            // converges without a cursor. Capped at 50 passes (50k docs) so a bad
            // selector can never spin forever.
            const cascade = async (collectionName, selector) => {
                let total = 0;
                for (let pass = 0; pass < 50; pass++) {
                    const res = await db.collection(collectionName).where(selector).update({
                        data: { promoterName: name }
                    });
                    const n = (res.stats && res.stats.updated) || 0;
                    total += n;
                    if (n === 0)
                        break;
                }
                return total;
            };
            // Match by promoterId, never by the old name: the id still matches records
            // that are already inconsistent, and it cannot catch a different promoter
            // who happens to share the name.
            try {
                updatedGuests += await cascade('guests', { promoterId: id, promoterName: _.neq(name) });
                updatedRegistrations += await cascade('registrations', { promoterId: id, promoterName: _.neq(name) });
            }
            catch (e) {
                console.error('updatePromoter: promoterId cascade failed', e);
            }
            // Legacy rows only: docs written before promoterId was stored alongside
            // promoterName have no id to match on, so exact old-name match is the only
            // handle left. Scoped to docs with a missing/empty promoterId so a namesake
            // promoter's records can never be caught. promoterId is deliberately NOT
            // backfilled here — a name match is not proof of ownership.
            if (oldName) {
                const legacy = _.or([
                    { promoterName: oldName, promoterId: _.exists(false) },
                    { promoterName: oldName, promoterId: '' }
                ]);
                try {
                    updatedGuests += await cascade('guests', legacy);
                    updatedRegistrations += await cascade('registrations', legacy);
                }
                catch (e) {
                    console.error('updatePromoter: legacy name cascade failed', e);
                }
            }
        }
        return { success: true, updatedGuests, updatedRegistrations };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// DELETE PROMOTER — guests referencing this promoter must be reassigned first
// (or explicitly unassigned), never silently orphaned. Two-phase: called without
// reassignToPromoterId, this refuses and reports affectedCount so the client can
// prompt for a replacement; called again with reassignToPromoterId (a promoter
// _id, or '' to mean "no replacement"), it reassigns then deletes.
async function deletePromoter(ctx) {
    const { db, event } = ctx;
    const { id } = event;
    try {
        if (!id)
            return { success: false, message: 'No ID provided' };
        const { reassignToPromoterId } = event;
        const affected = await db.collection('guests').where({ promoterId: id }).field({ _id: true }).limit(1000).get();
        const affectedCount = (affected.data || []).length;
        if (affectedCount > 0 && reassignToPromoterId === undefined) {
            // Caller hasn't decided yet — refuse and report how many guests are affected
            // so the client can prompt for a replacement (or explicit unassignment).
            return { success: false, requiresReassignment: true, affectedCount };
        }
        if (affectedCount > 0) {
            // promoCode moves with promoterId/promoterName — the All Guests filter groups
            // by promoCode, so a stale code would keep the guest under the deleted promoter.
            let newName = '';
            let newCode = '';
            if (reassignToPromoterId) {
                const target = await db.collection('promoters').doc(reassignToPromoterId).get();
                newName = (target.data && target.data.name) || '';
                newCode = (target.data && target.data.promoCode) || '';
            }
            await Promise.all(affected.data.map(g => db.collection('guests').doc(g._id).update({
                data: { promoterId: reassignToPromoterId || '', promoterName: newName, promoCode: newCode }
            })));
        }
        await db.collection('promoters').doc(id).remove();
        return { success: true, reassignedCount: affectedCount };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// CREATE PROMOTER
async function createPromoter(ctx) {
    const { db, event } = ctx;
    const { status } = event;
    try {
        const { name, promoCode, phone } = event;
        if (!name || !promoCode) {
            return { success: false, message: 'Name and promo code required' };
        }
        const existing = await db.collection('promoters').where({ promoCode }).get();
        if (existing.data.length > 0) {
            return { success: false, message: 'Promo code already taken' };
        }
        const res = await db.collection('promoters').add({
            data: {
                name,
                promoCode,
                phone: (phone || '').trim(),
                avatarUrl: '',
                status: 'approved',
                totalGuests: 0,
                createdAt: db.serverDate(),
                updatedAt: db.serverDate()
            }
        });
        return { success: true, promoterId: res._id };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
