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
exports.regFinancialProjection = exports.REG_FINANCIAL_FIELDS = void 0;
exports.isFinancialRegistration = isFinancialRegistration;
exports.getRegistrations = getRegistrations;
exports.getEventPromoters = getEventPromoters;
exports.getPromoterGuests = getPromoterGuests;
exports.uncheckGuest = uncheckGuest;
exports.cleanupOrphanRegistrations = cleanupOrphanRegistrations;
exports.dedupeRegistrations = dedupeRegistrations;
exports.backfillGuestNames = backfillGuestNames;
exports.backfillPhoneKeys = backfillPhoneKeys;
// Extracted verbatim from manageApplicationsV5/index.js (Stage 2 split).
// Registrations: list/delta reads, promoter views, arrival corrections and dry-run hygiene.
const counterSession = __importStar(require("./counterSession"));
const activityHistory = __importStar(require("./activityHistory"));
const errors_1 = require("./errors");
const collectionScan_1 = require("./collectionScan");
const phoneKey_1 = require("./core/phoneKey");
const activityReport_1 = require("./activityReport");
const registrationReadModel_1 = require("./registrationReadModel");
// ─── Registration financial guard ──────────────────────────────────────────
// Shared by every bulk registration removal below (event deletion, orphan
// cleanup, dedupe). Mirrors the guest app's freeRegistrationPolicy: a row that
// carries any order/transaction/payment reference is evidence of a purchase and
// is never removed automatically — a missing `paid` flag alone is not proof of
// a free ticket. Pure function over the projected fields; no I/O.
exports.REG_FINANCIAL_FIELDS = ['paid', 'refunded', 'paidAmountFen', 'amountFen', 'orderId',
    'transactionId', 'outTradeNo', 'paymentStatus', 'paymentId', 'purchaseId',
    'ticketKind', 'ticketType', 'status'];
const FINANCIAL_STATES = ['paid', 'settled', 'refunded', 'partially_refunded'];
function isFinancialRegistration(row) {
    if (!row)
        return false;
    const state = String(row.paymentStatus || '').toLowerCase();
    const status = String(row.status || '').toLowerCase();
    return row.paid === true || row.refunded === true ||
        Number(row.paidAmountFen) > 0 || Number(row.amountFen) > 0 ||
        !!row.orderId || !!row.transactionId || !!row.outTradeNo || !!row.paymentId || !!row.purchaseId ||
        FINANCIAL_STATES.includes(state) || FINANCIAL_STATES.includes(status) ||
        String(row.ticketKind || '').toLowerCase() === 'paid' ||
        String(row.ticketType || '').toLowerCase() === 'paid';
}
const regFinancialProjection = () => {
    const projection = {};
    exports.REG_FINANCIAL_FIELDS.forEach(key => { projection[key] = true; });
    return projection;
};
exports.regFinancialProjection = regFinancialProjection;
// GET REGISTRATIONS (paginated)
async function getRegistrations(ctx) {
    const { db, caller, event } = ctx;
    const { action, eventId } = event;
    try {
        const _ = db.command;
        // Pagination: the joined payload (registration + phone) grew past the
        // ~1MB callFunction reply cap on big events, failing the WHOLE call and
        // blanking the admin page. Heavy docs are now served page by page
        // (orderBy promoterName is stable, so skip/limit pages append cleanly),
        // and guestAvatar — the single longest field, unused by every list UI —
        // is projected out: ~1000 docs fit comfortably under the cap with it
        // gone. Two tiny extras keep the page's global numbers honest: the
        // total count and the arrival timestamps of every arrived guest.
        const PAGE_LIMIT = Math.min(Math.max(Number(event.limit) || 1000, 1), 1000);
        const OFFSET = Math.max(Number(event.offset) || 0, 0);
        // DELTA MODE — liveSync-driven refreshes. Only rows touched since the
        // caller's last sync travel back (server clock — every response of
        // this action carries serverNow), plus the tiny globals the pages
        // rebuild their views from. One check-in = one row over the wire
        // instead of the whole guest list. The change channel is the write
        // timestamps (createdAt/scannedAt/checkedInAt/updatedAt); anything
        // outside it (legacy un-checkes) is caught by the clients' periodic
        // FULL refresh, which stays the safety net.
        const SINCE = Number(event.since) || 0;
        if (SINCE > 0) {
            const sinceDate = new Date(SINCE);
            const [changedRes, eventRes, dutyStaffRes, countRes, arrivedTimesRes, promNamesRes] = await Promise.all([
                db.collection('registrations')
                    .where(_.and([
                    { eventId: event.eventId },
                    _.or([
                        { createdAt: _.gt(sinceDate) },
                        { scannedAt: _.gt(sinceDate) },
                        { checkedInAt: _.gt(sinceDate) },
                        { updatedAt: _.gt(sinceDate) }
                    ])
                ]))
                    .limit(500)
                    .field(registrationReadModel_1.REG_FIELDS)
                    .get(),
                db.collection('events').doc(event.eventId).get().catch(() => ({ data: {} })),
                db.collection('staff')
                    .where({ workedEventIds: event.eventId })
                    .field({ _id: true, name: true })
                    .get()
                    .catch(() => ({ data: [] })),
                db.collection('registrations').where({ eventId: event.eventId }).count(),
                db.collection('registrations')
                    .where({ eventId: event.eventId, arrivedAt: _.exists(true) })
                    .field({ arrivedAt: true, checkedInAt: true })
                    .limit(1000)
                    .get(),
                db.collection('registrations')
                    .where({ eventId: event.eventId })
                    .field({ promoterName: true })
                    .limit(1000)
                    .get()
            ]);
            const changed = changedRes.data || [];
            // The 500-row cap is not a complete delta. Force clients to reload
            // rather than advancing their cursor past unseen registrations.
            if (changed.length === 500)
                return { success: false, code: 'DELTA_OVERFLOW' };
            const healedPhones = await (0, registrationReadModel_1.healGuestPhones)(db, changed);
            const data = changed.map(r => Object.assign({}, r, { phone: r.guestPhone || healedPhones[r._openid] || '' }));
            return {
                success: true,
                delta: true,
                changed: data,
                event: eventRes.data,
                dutyStaff: dutyStaffRes.data || [],
                total: (countRes && countRes.total) || 0,
                promoterNames: [...new Set((promNamesRes.data || []).map(r => r.promoterName).filter(Boolean))].sort(),
                arrivedTimes: (arrivedTimesRes.data || [])
                    .filter(r => r.arrivedAt)
                    .map(r => ({ arrivedAt: r.arrivedAt || '', checkedInAt: r.checkedInAt || null })),
                serverNow: Date.now(),
                hasMore: false
            };
        }
        const [regsRes, eventRes, dutyStaffRes, countRes] = await Promise.all([
            db.collection('registrations')
                .where({ eventId: event.eventId })
                .orderBy('promoterName', 'asc')
                .orderBy('_id', 'asc')
                .skip(OFFSET)
                .limit(PAGE_LIMIT)
                .field(registrationReadModel_1.REG_FIELDS)
                .get(),
            // A missing/stale event doc must not take the whole response down —
            // the list itself is still perfectly renderable.
            db.collection('events').doc(event.eventId).get().catch(() => ({ data: {} })),
            // Staff who worked this event (workedEventIds is the sole source of truth) —
            // returned server-side so the client never reads the staff collection directly.
            db.collection('staff')
                .where({ workedEventIds: event.eventId })
                .field({ _id: true, name: true })
                .get()
                .catch(() => ({ data: [] })),
            db.collection('registrations').where({ eventId: event.eventId }).count()
        ]);
        const regs = regsRes.data || [];
        const total = (countRes && countRes.total) || 0;
        // Keep the event's stored guest counter exact for free — this count()
        // happens anyway; syncing it here costs zero extra queries (the read
        // side is attachGuestCounts in getEventsWithGuestCounts).
        if (eventRes.data && eventRes.data.guestCount !== total) {
            await db.collection('events').doc(event.eventId).update({
                data: { guestCount: total, guestCountSyncedAt: db.serverDate() }
            }).catch(() => { });
        }
        // Single-page fast path: when this ONE response already carries every
        // registration of the event (offset 0 and the page covers the total),
        // the two extra event-wide scans below are pure duplicates — derive the
        // arrival timestamps and the distinct promoter names from the docs
        // already in hand. That halves the heavy queries on exactly the events
        // the admin opens most (≤1000 guests), which matters while the function
        // still runs under a tight timeout. The scans stay for genuinely
        // paginated events, where the client assembles pages across calls.
        let arrivedTimes;
        let promoterNames;
        if (OFFSET === 0 && regs.length >= total) {
            arrivedTimes = regs
                .filter(r => r.arrivedAt)
                .map(r => ({ arrivedAt: r.arrivedAt || '', checkedInAt: r.checkedInAt || null }));
            promoterNames = [...new Set(regs.map(r => r.promoterName).filter(Boolean))].sort();
        }
        else {
            const [arrivedTimesRes, promNamesRes] = await Promise.all([
                db.collection('registrations')
                    .where({ eventId: event.eventId, arrivedAt: _.exists(true) })
                    .field({ arrivedAt: true, checkedInAt: true })
                    .limit(1000)
                    .get(),
                // Distinct promoter names for the filter chips — a names-only scan,
                // so the chip bar is COMPLETE from the first response regardless of
                // how many heavy registration docs are loaded/paginated.
                db.collection('registrations')
                    .where({ eventId: event.eventId })
                    .field({ promoterName: true })
                    .limit(1000)
                    .get()
            ]);
            // Truthiness filter: uncheckGuest leaves arrivedAt:null behind, which
            // _.exists(true) still matches — those rows must not count as arrivals.
            arrivedTimes = (arrivedTimesRes.data || [])
                .filter(r => r.arrivedAt)
                .map(r => ({ arrivedAt: r.arrivedAt || '', checkedInAt: r.checkedInAt || null }));
            promoterNames = [...new Set((promNamesRes.data || []).map(r => r.promoterName).filter(Boolean))].sort();
        }
        // Attach the phone (invisible STAFF/PROMOTER badge key, XLS presence
        // stars). Served from the registration's own guestPhone snapshot; rows
        // that predate the snapshot are healed from the guest profile once and
        // written back (see healGuestPhones) — no per-call join with the
        // ever-growing guests collection.
        const healedPhones = await (0, registrationReadModel_1.healGuestPhones)(db, regs);
        const data = regs.map(r => Object.assign({}, r, { phone: r.guestPhone || healedPhones[r._openid] || '' }));
        return {
            success: true,
            data,
            event: eventRes.data,
            dutyStaff: dutyStaffRes.data || [],
            total,
            promoterNames,
            arrivedTimes,
            hasMore: OFFSET + regs.length < total,
            // Server clock for the clients' delta cursor (see the since branch
            // above) — client clocks must never gate server-written timestamps.
            serverNow: Date.now()
        };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// GET EVENT PROMOTERS — the chip roster as its OWN lightweight request, so
// the chips render before any heavy guest page is fetched (names-only scan,
// exactly one small query). getRegistrations keeps returning promoterNames
// for backward compatibility with the published app.
async function getEventPromoters(ctx) {
    const { db, event } = ctx;
    const { eventId } = event;
    try {
        if (!eventId)
            return { success: false, message: 'No eventId' };
        const res = await db.collection('registrations')
            .where({ eventId })
            .field({ promoterName: true })
            .limit(1000)
            .get();
        const promoterNames = [...new Set((res.data || []).map(r => r.promoterName).filter(Boolean))].sort();
        return { success: true, promoterNames };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// GET PROMOTER GUESTS — every registration of ONE promoter on ONE event.
// This is the completeness guarantee behind the promoter chips: the answer
// is a server query scoped by (eventId, promoterName), never "whatever page
// of the list happens to be loaded" — it stays complete when the list UIs
// move to paged browsing.
async function getPromoterGuests(ctx) {
    const { db, event } = ctx;
    const { eventId } = event;
    try {
        const { promoterName } = event;
        if (!eventId || !promoterName)
            return { success: false, message: 'No eventId or promoterName' };
        const res = await db.collection('registrations')
            .where({ eventId, promoterName })
            .orderBy('createdAt', 'asc')
            .limit(1000)
            .field(registrationReadModel_1.REG_FIELDS)
            .get();
        const regs = res.data || [];
        const healedPhones = await (0, registrationReadModel_1.healGuestPhones)(db, regs);
        const data = regs.map(r => Object.assign({}, r, { phone: r.guestPhone || healedPhones[r._openid] || '' }));
        return { success: true, data, total: data.length };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// UNCHECK GUEST
async function uncheckGuest(ctx) {
    const { db, caller, event } = ctx;
    const { id, eventId } = event;
    try {
        const { registrationId } = event;
        if (!registrationId)
            return { success: false, message: 'No registrationId' };
        if (caller.role === 'counter' && event.counterSession) {
            const target = await db.collection('registrations').doc(registrationId).get().catch(() => null);
            if (!target || !target.data)
                return { success: false, message: 'Registration not found' };
            return counterSession.mutate(db, caller, event.counterSession, target.data.eventId, async (tx, session, venue) => {
                const reg = (await tx.collection('registrations').doc(registrationId).get()).data;
                if (!reg || reg.eventId !== session.eventId)
                    throw new Error('COUNTER_SESSION_INVALID');
                await tx.collection('registrations').doc(registrationId).update({
                    data: { arrivedAt: null, checkedInAt: null, scannedAt: null, updatedAt: db.serverDate() }
                });
                if (reg.arrivedAt || reg.scannedAt)
                    await activityHistory.append(tx, db, 'GUEST_UNCHECKED', caller, null, { _id: reg.eventId, title: reg.eventTitle, venueId: venue && venue._id, venueName: venue && venue.name }, { _id: registrationId, name: reg.guestName }, { sessionId: session.idHash }, activityHistory.id());
                return { success: true };
            });
        }
        const historyId = activityHistory.id();
        let correctedEventId = '';
        await db.runTransaction(async (tx) => {
            const reg = (await tx.collection('registrations').doc(registrationId).get()).data;
            if (!reg)
                throw new Error('Registration not found');
            correctedEventId = reg.eventId;
            const ev = (await tx.collection('events').doc(reg.eventId).get()).data;
            if (!ev || ev.archived || (ev.isClosed && (!ev.closedAt ||
                Date.now() - new Date(ev.closedAt.$date || ev.closedAt).getTime() > 7 * 86400000))) {
                throw new Error('Event amendment window closed');
            }
            if (!reg.arrivedAt && !reg.checkedInAt && !reg.scannedAt)
                return;
            await tx.collection('registrations').doc(registrationId).update({
                data: { arrivedAt: null, checkedInAt: null, scannedAt: null, updatedAt: db.serverDate() }
            });
            await activityHistory.append(tx, db, 'GUEST_UNCHECKED', caller, null, Object.assign({ _id: reg.eventId }, ev), { _id: registrationId, name: reg.guestName }, { registrationId, guestId: reg._openid || '', reason: caller.role + '_correction',
                before: { arrivedAt: reg.arrivedAt || null, scanned: !!reg.scannedAt },
                after: { arrivedAt: null, scanned: false } }, historyId);
        });
        // A closed event's Report 3 is rebuilt so the correction is archived and the
        // live row removed again; on failure the row simply stays live until the next run.
        const ev = await db.collection('events').doc(correctedEventId).get().catch(() => null);
        if (ev && ev.data && (ev.data.isClosed || ev.data.activityArchived))
            await (0, activityReport_1.refreshActivityReport)(correctedEventId);
        return { success: true };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// ─── One-shot hygiene actions (admin-only) ─────────────────────────────────
//
// CLEANUP ORPHAN REGISTRATIONS — removes registrations whose eventId points
// to a deleted event. Those rows are dead tickets in guests' My List: the
// event page can't load, and they pollute counts. dryRun=true only reports.
//
// Safety rules (all three were missing before):
//  • The live-event set is read COMPLETELY. Closed/archived event stubs are
//    kept forever, so a single 1000-row page soon excludes real events — and
//    every registration of an event past that page was classified "orphan".
//  • Payment records are never bulk-deleted (isFinancialRegistration); they
//    are reported for manual reconciliation.
//  • Each candidate is re-verified against `events` right before removal
//    (batched `_id in [...]` query — an unreadable answer aborts the whole
//    run instead of guessing that the event is gone).
async function cleanupOrphanRegistrations(ctx) {
    const { db, event } = ctx;
    const { action, eventId } = event;
    // No financial-order verification or atomic history for this legacy
    // bulk action. Never execute its destructive branch on production rows.
    if (!event.dryRun)
        return { success: false, code: 'REVIEW_REQUIRED', message: 'Orphan cleanup is dry-run only until orders and audit can be verified' };
    try {
        const liveIds = new Set();
        const scannedEvents = await (0, collectionScan_1.scanCollection)(db, 'events', { _id: true }, e => liveIds.add(e._id));
        const orphans = [];
        const scannedRegistrations = await (0, collectionScan_1.scanCollection)(db, 'registrations', Object.assign({ _id: true, eventId: true, eventTitle: true, guestName: true }, (0, exports.regFinancialProjection)()), r => { if (!liveIds.has(r.eventId))
            orphans.push(r); });
        // Rows without an eventId can never resolve to any event, so they are
        // orphans by construction; the financial guard still applies.
        const removable = orphans.filter(r => !isFinancialRegistration(r));
        const protectedCount = orphans.length - removable.length;
        if (event.dryRun) {
            return { success: true, dryRun: true, orphanCount: orphans.length, protectedCount,
                scannedEvents, scannedRegistrations,
                sample: removable.slice(0, 10).map(r => ({ eventTitle: r.eventTitle || '—', guestName: r.guestName || '' })) };
        }
        // Fail-closed re-verification: chunk the candidate event ids, ask the
        // events collection which ones exist NOW. A query failure throws and
        // nothing is deleted.
        const _ = db.command;
        const stillLive = new Set();
        const candidateEventIds = [...new Set(removable.map(r => r.eventId).filter(Boolean))];
        for (let i = 0; i < candidateEventIds.length; i += 100) {
            const chunk = candidateEventIds.slice(i, i + 100);
            const res = await db.collection('events').where({ _id: _.in(chunk) }).field({ _id: true }).get();
            if (!Array.isArray(res.data))
                throw new Error('Could not verify orphan event ids. Nothing was deleted.');
            res.data.forEach(e => stillLive.add(e._id));
        }
        let removed = 0;
        let failed = 0;
        let skippedLive = 0;
        for (const r of removable) {
            if (stillLive.has(r.eventId)) {
                skippedLive++;
                continue;
            }
            try {
                const out = await db.collection('registrations').doc(r._id).remove();
                if (out && out.stats && out.stats.removed === 1)
                    removed++;
                else
                    failed++;
            }
            catch (e) {
                failed++;
            }
        }
        return { success: failed === 0, removed, failed, skippedLive, protectedCount, orphanCount: orphans.length,
            ...(failed ? { message: failed + ' orphan registration(s) could not be removed; re-run to retry.' } : {}) };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// DEDUPE REGISTRATIONS — one registration per (event, guest). Rows written
// before the deterministic-_id fix could double up on a double-tap/retry.
// dryRun reports.
//
// Which row survives, and which groups are left alone:
//  • Rows WITHOUT an _openid are skipped entirely. Keying them on "?"
//    collapsed every anonymous row of an event (walk-ins, promoter-entered
//    guests) into ONE group and deleted all but the first.
//  • The canonical row is `eventId + '_' + openid` — the id payments and the
//    guest app both read/write (free→paid upgrade, QR scan, re-registration).
//    When it exists it survives, so the next write lands on it instead of
//    re-creating the duplicate. Otherwise the "best" row survives: not
//    cancelled, then arrivedAt/checkedInAt, then scannedAt, then earliest
//    createdAt (the previous rule).
//  • Groups touching money are reported, never auto-resolved: a paid row on
//    a legacy id, or two paid rows, needs a human (refund/merge decision).
//    The one safe case — canonical paid row plus non-financial legacy
//    duplicates — is cleaned, since that is exactly the free→paid upgrade
//    the deterministic id was introduced for.
//  • A group is skipped when the survivor lacks an arrival mark that a
//    duplicate carries: dedupe must never delete the only check-in record.
async function dedupeRegistrations(ctx) {
    const { db, event } = ctx;
    const { eventId, status } = event;
    if (!event.dryRun)
        return { success: false, code: 'REVIEW_REQUIRED', message: 'Dedupe is dry-run only until orders and audit can be verified' };
    try {
        const byKey = {};
        let skippedWithoutIdentity = 0;
        const scanned = await (0, collectionScan_1.scanCollection)(db, 'registrations', Object.assign({ _id: true, _openid: true, eventId: true, eventTitle: true, guestName: true,
            arrivedAt: true, scannedAt: true, checkedInAt: true, createdAt: true }, (0, exports.regFinancialProjection)()), r => {
            if (!r._openid || !r.eventId) {
                skippedWithoutIdentity++;
                return;
            }
            const key = r.eventId + '|' + r._openid;
            (byKey[key] = byKey[key] || []).push(r);
        });
        const isCancelled = r => String(r.status || '').toLowerCase() === 'cancelled';
        const hasArrival = r => !!(r.arrivedAt || r.checkedInAt || r.scannedAt);
        const rank = (r) => (isCancelled(r) ? 0 : 4) + (r.arrivedAt || r.checkedInAt ? 3 : 0) + (r.scannedAt ? 2 : 0);
        const createdMs = (r) => {
            const v = r.createdAt;
            const raw = (typeof v === 'object' && v !== null && v.$date !== undefined) ? v.$date : v;
            const t = new Date(raw).getTime();
            return isNaN(t) ? Infinity : t;
        };
        const remove = [];
        const affectedEventIds = new Set();
        let collapsedGroups = 0;
        let protectedGroups = 0;
        let needsMerge = 0;
        Object.values(byKey).forEach(list => {
            if (list.length < 2)
                return;
            const canonicalId = list[0].eventId + '_' + list[0]._openid;
            const canonical = list.find(r => r._id === canonicalId);
            let keep;
            if (canonical) {
                if (list.some(r => r._id !== canonicalId && isFinancialRegistration(r))) {
                    protectedGroups++;
                    return;
                }
                keep = canonical;
            }
            else {
                if (list.some(isFinancialRegistration)) {
                    protectedGroups++;
                    return;
                }
                keep = list.slice().sort((a, b) => rank(b) - rank(a) || createdMs(a) - createdMs(b))[0];
            }
            const others = list.filter(r => r._id !== keep._id);
            // A cancelled survivor next to a live duplicate is a conflict, not a dup.
            if (isCancelled(keep) && others.some(r => !isCancelled(r))) {
                needsMerge++;
                return;
            }
            if (!hasArrival(keep) && others.some(hasArrival)) {
                needsMerge++;
                return;
            }
            others.forEach(r => { remove.push(r); affectedEventIds.add(r.eventId); });
            collapsedGroups++;
        });
        if (event.dryRun) {
            return { success: true, dryRun: true, duplicateDocs: remove.length, duplicateGroups: collapsedGroups,
                protectedGroups, needsMerge, skippedWithoutIdentity, scanned,
                sample: remove.slice(0, 10).map(r => ({ eventTitle: r.eventTitle || '—', guestName: r.guestName || '' })) };
        }
        let removed = 0;
        let failed = 0;
        for (const r of remove) {
            try {
                const out = await db.collection('registrations').doc(r._id).remove();
                if (out && out.stats && out.stats.removed === 1)
                    removed++;
                else
                    failed++;
            }
            catch (e) {
                failed++;
            }
        }
        // Removed duplicates mean stored guest counters are now overstated —
        // recount every affected event once so the Events tab heals immediately.
        // Runs even when some removals failed: the count must reflect what is
        // actually gone, not what the run intended.
        for (const evId of affectedEventIds) {
            try {
                const cnt = await db.collection('registrations').where({ eventId: evId }).count();
                await db.collection('events').doc(evId).update({
                    data: { guestCount: cnt.total || 0, guestCountSyncedAt: db.serverDate() }
                }).catch(() => { });
            }
            catch (e) { /* lazy recount covers this elsewhere */ }
        }
        return { success: failed === 0, removed, failed, protectedGroups, needsMerge, skippedWithoutIdentity,
            ...(failed ? { message: failed + ' duplicate(s) could not be removed; re-run to retry.' } : {}) };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// BACKFILL GUEST NAMES — registrations store a guestName snapshot taken at
// signup; rows written while the name was lost to the nickname-input race
// (or by since-deleted nameless profiles) show blank in every list. Patch
// them from the CURRENT guest profile of the same openid. dryRun reports.
async function backfillGuestNames(ctx) {
    const { db, event } = ctx;
    try {
        const nameByOpenid = {};
        const GBATCH = 1000;
        for (let offset = 0; offset < 50000; offset += GBATCH) {
            const guestsRes = await db.collection('guests')
                .field({ _openid: true, nickName: true })
                .skip(offset)
                .limit(GBATCH)
                .get();
            const gDocs = guestsRes.data || [];
            gDocs.forEach(g => {
                if (g.nickName && String(g.nickName).trim() && g._openid) {
                    nameByOpenid[g._openid] = String(g.nickName).trim();
                }
            });
            if (gDocs.length < GBATCH)
                break;
        }
        const fixes = [];
        const BATCH = 1000;
        for (let offset = 0; offset < 50000; offset += BATCH) {
            const res = await db.collection('registrations')
                .field({ _id: true, _openid: true, guestName: true })
                .skip(offset)
                .limit(BATCH)
                .get();
            const docs = res.data || [];
            docs.forEach(r => {
                const name = nameByOpenid[r._openid];
                if (name && (!r.guestName || !String(r.guestName).trim()))
                    fixes.push({ _id: r._id, name });
            });
            if (docs.length < BATCH)
                break;
        }
        if (event.dryRun) {
            return { success: true, dryRun: true, fixableCount: fixes.length };
        }
        for (const f of fixes) {
            await db.collection('registrations').doc(f._id).update({ data: { guestName: f.name } });
        }
        return { success: true, patched: fixes.length };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// BACKFILL PHONE KEYS — guests.phoneKey is the indexed, international-safe
// identity clientAuth's phoneLookup matches on; rows written before it
// existed carry no key. Cursor scan (no skip/offset), dry-run unless
// apply === true, and each write re-checks that the key is still absent.
// The owner creates the guests(phoneKey) index separately; nothing is
// deleted and no other field is touched.
async function backfillPhoneKeys(ctx) {
    const { db, event } = ctx;
    try {
        const fixes = [];
        await (0, collectionScan_1.scanCollection)(db, 'guests', { phone: true, phoneKey: true }, row => {
            if (row.phoneKey !== undefined)
                return;
            const key = (0, phoneKey_1.phoneKey)(row.phone);
            if (key)
                fixes.push({ _id: row._id, key });
        });
        if (event.apply !== true)
            return { success: true, dryRun: true, fixableCount: fixes.length };
        let patched = 0;
        for (const f of fixes) {
            const changed = await db.collection('guests')
                .where({ _id: f._id, phoneKey: db.command.exists(false) })
                .update({ data: { phoneKey: f.key } });
            patched += (changed.stats && changed.stats.updated) || 0;
        }
        return { success: true, patched, candidates: fixes.length };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
