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
exports.getEvents = getEvents;
exports.saveEvent = saveEvent;
exports.deleteEvent = deleteEvent;
exports.closeEvent = closeEvent;
exports.cleanupClosedEventImages = cleanupClosedEventImages;
exports.getEventsWithGuestCounts = getEventsWithGuestCounts;
// Extracted verbatim from manageApplicationsV5/index.js (Stage 2 split).
// Events: listing with stored guest counts, save, guarded deletion, close and image purge.
const runtime_1 = require("./runtime");
const activityArchive = __importStar(require("./activityArchive"));
const activityHistory = __importStar(require("./activityHistory"));
const assignment = __importStar(require("./assignment"));
const eventTime_1 = require("./core/eventTime");
const time_1 = require("./time");
const errors_1 = require("./errors");
const reports_1 = require("./reports");
const activityReport_1 = require("./activityReport");
const registrations_1 = require("./registrations");
// Guest counts for the Events tab / past events, from the STORED counter on
// the event doc. Exact writers (payments inc on new registrations, the count
// sync inside getRegistrations) stamp guestCountSyncedAt; a stored count that
// is missing or older than COUNT_STALE_MS is recounted once and written back.
// Free registrations are still written client-side by the published guest app
// (no server hook yet), so the stale window bounds how far the stored counter
// can lag until that write moves server-side — while keeping the tab at one
// cheap read per event in the common case instead of a count() fan-out.
const COUNT_STALE_MS = 5 * 60 * 1000;
async function attachGuestCounts(db, events, includeArrivedCounts = false) {
    return Promise.all(events.map(async (ev) => {
        if (includeArrivedCounts) {
            let arrivedCount = null;
            try {
                // Count every valid arrival, including manual NO SCAN marks and paid
                // guests. Database count() has no client page-size truncation.
                const count = await db.collection('registrations').where(db.command.and([
                    { eventId: ev._id },
                    { arrivedAt: db.command.exists(true) },
                    { arrivedAt: db.command.nin([null, '', false, 0]) }
                ])).count();
                arrivedCount = Number(count.total) || 0;
            }
            catch (_) { /* unknown is not zero; the client displays a dash */ }
            ev = Object.assign({}, ev, { arrivedCount });
        }
        const hasStored = typeof ev.guestCount === 'number';
        const fresh = hasStored && (Date.now() - (0, time_1.dateFieldToMs)(ev.guestCountSyncedAt)) < COUNT_STALE_MS;
        if (fresh)
            return Object.assign({}, ev, { guestCount: ev.guestCount });
        try {
            const cnt = await db.collection('registrations').where({ eventId: ev._id }).count();
            const n = cnt.total || 0;
            await db.collection('events').doc(ev._id).update({
                data: { guestCount: n, guestCountSyncedAt: db.serverDate() }
            }).catch(() => { });
            return Object.assign({}, ev, { guestCount: n });
        }
        catch (e) {
            return Object.assign({}, ev, { guestCount: hasStored ? ev.guestCount : 0 });
        }
    }));
}
// ─── Closed-event image purge ──────────────────────────────────────────────
// Policy: an event's photos are only needed while it is live (feed cards,
// event page). The moment it flips to closed/past they are dead weight in
// cloud storage, so every close path also deletes the files AND blanks the
// doc fields — clients then stop resolving (and caching) URLs that no longer
// exist. Never throws: closing must not fail because of cleanup; anything
// left behind is caught by the idempotent cleanupClosedEventImages action.
const IMAGE_DOC_FIELDS = ['coverImage', 'promoImage', 'images', 'promoImages', 'promoMaterials'];
function collectEventFileIds(eventDoc) {
    const ids = [];
    IMAGE_DOC_FIELDS.forEach(f => {
        const v = eventDoc && eventDoc[f];
        if (typeof v === 'string' && v.indexOf('cloud://') === 0)
            ids.push(v);
        else if (Array.isArray(v))
            v.forEach(u => {
                if (typeof u === 'string' && u.indexOf('cloud://') === 0)
                    ids.push(u);
            });
    });
    return ids;
}
async function purgeEventImages(db, eventDoc) {
    if (!eventDoc || !eventDoc._id)
        return 0;
    try {
        const fileIds = collectEventFileIds(eventDoc);
        const clear = {};
        IMAGE_DOC_FIELDS.forEach(f => {
            const v = eventDoc[f];
            const has = typeof v === 'string' ? !!v : (Array.isArray(v) && v.length > 0);
            if (has)
                clear[f] = Array.isArray(v) ? [] : '';
        });
        if (fileIds.length > 0) {
            await runtime_1.cloud.deleteFile({ fileList: fileIds });
        }
        if (Object.keys(clear).length > 0) {
            await db.collection('events').doc(eventDoc._id).update({ data: clear });
        }
        return fileIds.length;
    }
    catch (e) {
        return 0;
    }
}
// Compatible event-deletion hotfix: no auth, environment or payment changes.
async function deleteEventSafely(db, targetId, context, caller) {
    const startedAt = Date.now();
    const budgetMs = 40000;
    const batchSize = 100;
    const maxBatches = 50;
    // Keep financial preflight even though linked registrations now block deletion.
    const financialFields = registrations_1.REG_FINANCIAL_FIELDS.slice();
    const projection = { _id: true, eventId: true };
    financialFields.forEach(key => { projection[key] = true; });
    const operationId = require('crypto').randomBytes(12).toString('hex');
    let ownsGate = false;
    function fail(code, message) {
        const error = new Error(message);
        error.code = code;
        throw error;
    }
    function budget() {
        if (Date.now() - startedAt >= budgetMs) {
            fail('EVENT_DELETE_RETRY', 'Deletion reached its safe time budget. Please retry.');
        }
    }
    const financial = row => (0, registrations_1.isFinancialRegistration)(row);
    async function ensureNoOrders() {
        budget();
        const result = await db.collection('orders').where({ eventId: targetId }).count();
        if (!result || typeof result.total !== 'number') {
            fail('EVENT_DELETE_UNVERIFIED', 'Could not verify linked payment orders. Nothing will be deleted.');
        }
        if (result.total > 0) {
            fail('EVENT_HAS_PAYMENT_ORDERS', 'This event has payment orders. Resolve purchases/refunds before permanent deletion. Orders and payments were not changed.');
        }
    }
    async function ensureNoPaidTickets() {
        let offset = 0;
        let pages = 0;
        while (true) {
            budget();
            const result = await db.collection('registrations').where({ eventId: targetId })
                .orderBy('_id', 'asc').skip(offset).field(projection).limit(batchSize).get();
            const rows = result.data;
            if (!Array.isArray(rows))
                fail('EVENT_DELETE_UNVERIFIED', 'Could not verify event tickets.');
            if (!rows.length)
                return;
            if (pages >= maxBatches)
                fail('EVENT_DELETE_LIMIT', 'Too many tickets for a safe single deletion. No tickets have been removed.');
            if (rows.some(financial)) {
                fail('EVENT_HAS_PAID_TICKETS', 'This event has paid or financial ticket records, including TEST tickets marked paid. Resolve them before permanent deletion. Purchased tickets were not deleted.');
            }
            offset += rows.length;
            pages++;
        }
    }
    try {
        if (typeof targetId !== 'string' || !targetId)
            fail('INVALID_EVENT_ID', 'No valid event ID provided.');
        // Financial preflight happens BEFORE closing or deleting anything. Fail
        // closed on unavailable collections/queries; never guess a zero count.
        await ensureNoOrders();
        await ensureNoPaidTickets();
        const verifiedArchive = await activityArchive.archivedEventRows(runtime_1.cloud, db, targetId);
        if (!verifiedArchive || !verifiedArchive.ready)
            fail('EVENT_DELETE_ARCHIVE_REQUIRED', 'Close the event and verify Report 3 before permanent deletion.');
        await activityArchive.verifiedReport3(runtime_1.cloud, verifiedArchive.record);
        const existing = await db.collection('events').where({ _id: targetId }).limit(1).get();
        if (!Array.isArray(existing.data))
            fail('EVENT_DELETE_UNVERIFIED', 'Could not read the event.');
        const eventDoc = existing.data[0];
        if (eventDoc) {
            // Existing createOrder rejects isClosed, but an earlier request can
            // still finish for up to its runtime. Paid inventory requires a stable
            // closed window before removing the event; do not change payments.
            const toMillis = value => {
                if (value && typeof value === 'object' && '$date' in value)
                    value = value.$date;
                const parsed = value instanceof Date ? value.getTime()
                    : typeof value === 'number' ? value : Date.parse(value);
                return Number.isFinite(parsed) ? parsed : 0;
            };
            const closedSince = Math.max(toMillis(eventDoc.closedAt), toMillis(eventDoc.updatedAt), Number(eventDoc.deletionClosedAtMs) || 0);
            const hasPaidInventory = eventDoc.isPaid === true || eventDoc.hasPaidPackages === true ||
                [].concat(eventDoc.tickets || [], eventDoc.paidPackages || []).some(ticket => ticket && Number(ticket.price) > 0);
            const stableClosure = eventDoc.isClosed === true && closedSince > 0 && Date.now() - closedSince >= 65000;
            const selector = { _id: targetId };
            if (eventDoc.deleting === true) {
                if (Number(eventDoc.deletionStartedAtMs) > Date.now() - 65000) {
                    fail('EVENT_DELETE_IN_PROGRESS', 'Another deletion is in progress. Please retry in a minute.');
                }
                selector.deleting = true;
                selector.deletionStartedAtMs = Object.prototype.hasOwnProperty.call(eventDoc, 'deletionStartedAtMs')
                    ? eventDoc.deletionStartedAtMs : db.command.exists(false);
            }
            else {
                selector.deleting = db.command.neq(true);
            }
            const gated = await db.collection('events').where(selector).update({ data: {
                    deleting: true, isClosed: true, deletionOperationId: operationId,
                    // Without closedAt, the existing archival sweep treats a fresh
                    // closure as already due. Preserve a real closure timestamp.
                    closedAt: eventDoc.isClosed === true && eventDoc.closedAt ? eventDoc.closedAt : db.serverDate(),
                    deletionClosedAtMs: eventDoc.isClosed === true && closedSince > 0 ? closedSince : Date.now(),
                    deletionStartedAtMs: Date.now(), updatedAt: db.serverDate()
                } });
            if (!gated.stats || gated.stats.updated !== 1) {
                fail('EVENT_DELETE_RETRY', 'The event changed before deletion. Please retry.');
            }
            ownsGate = true;
            if (hasPaidInventory && !stableClosure) {
                fail('EVENT_DELETE_WAIT', 'Ticket sales are now closed. Retry deletion after 65 seconds so in-flight payment requests can finish. No tickets were removed.');
            }
        }
        await ensureNoOrders();
        await ensureNoPaidTickets();
        // Published Wallet clients still read registrations. Never remove them as
        // a side effect of deleting an event until their archival migration ships.
        const tickets = await db.collection('registrations').where({ eventId: targetId }).count();
        if (!tickets || typeof tickets.total !== 'number')
            fail('EVENT_DELETE_UNVERIFIED', 'Could not verify linked registrations.');
        if (tickets.total)
            fail('EVENT_DELETE_HAS_REGISTRATIONS', 'Preserve registrations until their archive and client migration are verified.');
        await ensureNoOrders();
        await ensureNoPaidTickets();
        budget();
        const deletionAuditId = activityHistory.id();
        await db.runTransaction(async (tx) => {
            const snapshot = (await tx.collection('events').doc(targetId).get()).data;
            if (!snapshot)
                return;
            if (ownsGate && snapshot.deletionOperationId !== operationId)
                fail('EVENT_DELETE_RETRY', 'Deletion gate changed.');
            const linked = await tx.collection('registrations').where({ eventId: targetId }).count();
            if (!linked || linked.total !== 0)
                fail('EVENT_DELETE_HAS_REGISTRATIONS', 'Linked registrations must be preserved.');
            await tx.collection('events').doc(targetId).remove();
            await activityHistory.append(tx, db, 'EVENT_DELETED', caller, null, snapshot, { _id: targetId, name: snapshot.title }, {}, deletionAuditId);
        });
        const [events, registrations] = await Promise.all([
            db.collection('events').where({ _id: targetId }).count(),
            db.collection('registrations').where({ eventId: targetId }).count()
        ]);
        if (!events || events.total !== 0 || !registrations || registrations.total !== 0) {
            fail('EVENT_DELETE_UNVERIFIED', 'Event deletion is not complete. Please retry; success was not confirmed.');
        }
        return { success: true, removedEvent: true,
            removedRegistrations: 0,
            remainingEvents: 0, remainingRegistrations: 0 };
    }
    catch (error) {
        // Leave ordinary closure in place, but release OUR deleting marker so a
        // paid order can still recover its ticket through the existing healer.
        if (ownsGate) {
            await db.collection('events').where({ _id: targetId, deletionOperationId: operationId })
                .update({ data: { deleting: false, deletionOperationId: '', deletionStartedAtMs: 0 } })
                .catch(() => { });
        }
        const code = error.code || 'EVENT_DELETE_FAILED';
        const message = code + ': ' + String(error.message || 'Event deletion failed.');
        const requestId = context && (context.request_id || context.requestId);
        console.error('[event-delete]', { eventId: targetId, code, message, requestId });
        return { success: false, code, error: message, message, ...(requestId ? { requestId } : {}) };
    }
}
// GET EVENTS — the ONLY way the client may list events. A query issued from the
// miniprogram client is hard-capped at 20 docs no matter what .limit() says; only a
// cloud function gets the 1000 ceiling. Ordered ascending, that cap returned the
// OLDEST 20 events and today's event never arrived (calendar page, counter workspace).
// Params are all optional and combine: dateFrom/dateTo (inclusive range), dateGte
// (lower bound only), venueName (exact).
async function getEvents(ctx) {
    const { db, event } = ctx;
    try {
        const { dateFrom, dateTo, dateGte, venueName } = event;
        const _ = db.command;
        const where = {};
        if (venueName)
            where.venueName = venueName;
        if (dateFrom && dateTo)
            where.date = _.gte(dateFrom).and(_.lte(dateTo));
        else if (dateFrom)
            where.date = _.gte(dateFrom);
        else if (dateTo)
            where.date = _.lte(dateTo);
        else if (dateGte)
            where.date = _.gte(dateGte);
        const res = await db.collection('events')
            .where(where)
            .orderBy('date', 'asc')
            .limit(1000)
            .get();
        return { success: true, data: res.data || [] };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// SAVE EVENT (create or update)
async function saveEvent(ctx) {
    const { db, caller, event } = ctx;
    const { status } = event;
    try {
        const { id, eventData } = event;
        if (!eventData)
            return { success: false, message: 'No event data' };
        const historyId = activityHistory.id();
        if (id) {
            await db.runTransaction(async (tx) => {
                const before = (await tx.collection('events').doc(id).get()).data;
                if (!before)
                    throw (0, errors_1.exposed)('Event not found');
                await assignment.validateAssignee(tx, eventData.counterStaffId);
                await assignment.validateSchedule(tx, db, eventData, id);
                const after = { ...before, ...eventData, _id: id };
                const diff = activityHistory.changes(before, after);
                await tx.collection('events').doc(id).update({ data: { ...eventData, updatedAt: db.serverDate() } });
                if (Object.keys(diff).length)
                    await activityHistory.append(tx, db, 'EVENT_UPDATED', caller, null, after, { _id: id, name: after.title }, { details: diff }, historyId);
            });
            return { success: true, id };
        }
        else {
            return await db.runTransaction(async (tx) => {
                await assignment.validateAssignee(tx, eventData.counterStaffId);
                await assignment.validateSchedule(tx, db, eventData);
                const res = await tx.collection('events').add({ data: {
                        ...eventData, status: 'active', createdAt: db.serverDate(), updatedAt: db.serverDate()
                    } });
                const created = { ...eventData, _id: res._id };
                await activityHistory.append(tx, db, 'EVENT_CREATED', caller, null, created, { _id: res._id, name: created.title }, {}, historyId);
                return { success: true, id: res._id };
            });
        }
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// DELETE EVENT
async function deleteEvent(ctx) {
    const { db, caller, context, event } = ctx;
    const { id, eventId } = event;
    return deleteEventSafely(db, eventId || id, context, caller);
}
// CLOSE EVENT — mark event as closed
async function closeEvent(ctx) {
    const { db, caller, event } = ctx;
    const { id, status } = event;
    try {
        const { eventId, closedBy } = event;
        if (!eventId)
            return { success: false, message: 'No eventId' };
        // Closing freezes the two reports, then kills the photos (see
        // buildEventReports / purgeEventImages). Any failure inside is
        // swallowed — the close itself must always succeed.
        let purgedImages = 0;
        let reportBuilt = false;
        let closureSnapshot = null;
        try {
            const evRes = await db.collection('events').doc(eventId).get();
            if (evRes && evRes.data) {
                const evDoc = Object.assign({ _id: eventId }, evRes.data);
                closureSnapshot = evDoc;
                const rep = await (0, reports_1.buildEventReports)(db, evDoc);
                reportBuilt = !!(rep && rep.ok);
            }
        }
        catch (e) { /* closing still proceeds */ }
        const historyId = activityHistory.id();
        await db.runTransaction(async (tx) => {
            const before = (await tx.collection('events').doc(eventId).get()).data;
            if (!before)
                throw new Error('Event not found');
            if (before.isClosed)
                return;
            await tx.collection('events').doc(eventId).update({ data: {
                    status: 'closed', isClosed: true, hasReports: reportBuilt,
                    closedAt: db.serverDate(), closedBy: caller.name || 'Administrator'
                } });
            await activityHistory.append(tx, db, 'EVENT_COMPLETED', caller, null, before, { _id: eventId, name: before.title }, { details: { status: { from: before.status || 'active', to: 'closed' } } }, historyId);
        });
        const activityReport = await (0, activityReport_1.refreshActivityReport)(eventId);
        if (closureSnapshot)
            purgedImages = await purgeEventImages(db, closureSnapshot).catch(() => 0);
        return { success: true, purgedImages, reportBuilt, activityReportBuilt: activityReport.ok };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// CLEANUP CLOSED EVENT IMAGES — one-shot retro purge for events that were
// closed before the purge-on-close policy existed. Idempotent: events with
// already-blank image fields contribute nothing, so it is safe to re-run.
// Trigger from the DevTools cloud console (云端测试) with {"action":"cleanupClosedEventImages"}.
async function cleanupClosedEventImages(ctx) {
    const { db } = ctx;
    try {
        const _ = db.command;
        const res = await db.collection('events').where({ isClosed: _.eq(true) }).limit(100).get();
        let purgedFiles = 0;
        let eventsCleaned = 0;
        for (const ev of (res.data || [])) {
            const n = await purgeEventImages(db, ev);
            if (n > 0) {
                purgedFiles += n;
                eventsCleaned++;
            }
        }
        return { success: true, purgedFiles, eventsCleaned };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
async function getEventsWithGuestCounts(ctx) {
    const { db, event } = ctx;
    const { id, status } = event;
    try {
        const { dateFilter, mode } = event;
        if (!dateFilter)
            return { success: false, message: 'No dateFilter' };
        let eventsQuery;
        if (mode === 'past') {
            const _ = db.command;
            eventsQuery = db.collection('events')
                .where(_.or([{ date: _.lte(dateFilter) }, { isClosed: _.eq(true) }]))
                .orderBy('date', 'desc')
                .limit(50);
        }
        else if (mode === 'upcoming') {
            // STATUS-based, not time-window based: an event is current while
            // its isClosed flag is unset/false — no date arithmetic decides
            // visibility. Time only FLIPS the status (the admin's close button
            // elsewhere, or the lazy auto-close right below), matching the
            // admin model: "active until closed by button or by time".
            const _ = db.command;
            const openRes = await db.collection('events')
                .where({ isClosed: _.neq(true) })
                .orderBy('date', 'asc')
                .limit(100)
                .get();
            const openEvents = openRes.data || [];
            // Lazy auto-close: anything past its end time (endTime < 12:00 →
            // next day, the same night-event rule as everywhere else) gets the
            // flag stamped now, so ended events leave the active list the very
            // next time it is read — no one has to open them first.
            const nowMs = Date.now();
            const endedIds = [];
            for (const ev of openEvents) {
                if (!ev.date || !ev.endTime)
                    continue;
                if ((0, eventTime_1.eventHasEnded)(ev, nowMs))
                    endedIds.push(ev._id);
            }
            if (endedIds.length > 0) {
                // Auto-closed events get the same treatment as button-closed ones:
                // reports frozen first, photos purged, then the status flip.
                await Promise.all(openEvents
                    .filter(ev => endedIds.indexOf(ev._id) !== -1)
                    .map(async (ev) => {
                    const rep = await (0, reports_1.buildEventReports)(db, ev);
                    const auditId = activityHistory.id();
                    await db.runTransaction(async (tx) => {
                        const live = (await tx.collection('events').doc(ev._id).get()).data;
                        if (!live || live.isClosed || !(0, eventTime_1.eventHasEnded)(live))
                            return;
                        await tx.collection('events').doc(ev._id).update({ data: {
                                isClosed: true, closedBy: 'Auto', hasReports: !!(rep && rep.ok),
                                closedAt: db.serverDate(), updatedAt: db.serverDate()
                            } });
                        await activityHistory.append(tx, db, 'EVENT_AUTO_COMPLETED', null, null, live, { _id: ev._id, name: live.title }, {}, auditId);
                    });
                    await (0, activityReport_1.refreshActivityReport)(ev._id);
                    await purgeEventImages(db, ev).catch(() => { });
                }));
            }
            const events = openEvents.filter(ev => endedIds.indexOf(ev._id) === -1);
            return { success: true, data: await attachGuestCounts(db, events, event.includeArrivedCounts === true) };
        }
        else if (mode === 'active') {
            // Query yesterday + today to catch night events spanning midnight
            const prev = new Date(dateFilter);
            prev.setDate(prev.getDate() - 1);
            const prevStr = prev.getFullYear() + '-' +
                String(prev.getMonth() + 1).padStart(2, '0') + '-' +
                String(prev.getDate()).padStart(2, '0');
            const _ = db.command;
            eventsQuery = db.collection('events')
                .where({ date: _.gte(prevStr).and(_.lte(dateFilter)) })
                .orderBy('date', 'desc')
                .limit(20);
        }
        else {
            eventsQuery = db.collection('events').where({ date: dateFilter });
        }
        const evRes = await eventsQuery.get();
        const events = evRes.data || [];
        return { success: true, data: await attachGuestCounts(db, events, event.includeArrivedCounts === true) };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
