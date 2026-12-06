"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.id = void 0;
exports.changes = changes;
exports.record = record;
exports.append = append;
exports.venuePage = venuePage;
exports.eventPage = eventPage;
exports.timeline = timeline;
exports.sessions = sessions;
exports.stamp = stamp;
exports.collectLive = collectLive;
exports.rowMatches = rowMatches;
const crypto = require('crypto');
const { eventHasEnded: ended } = require('./core/eventTime');
const HISTORY = 'counter_session_history';
const EVENTS = 'events';
const id = () => crypto.randomBytes(16).toString('hex');
exports.id = id;
const safe = value => typeof value === 'string' ? value.slice(0, 160) : value;
const BUSINESS = ['title', 'date', 'startTime', 'endTime', 'venueId', 'venueName', 'partyCapacity',
    'afterPartyCapacity', 'lateAfterPartyCapacity', 'counterStaffId', 'hasFreeEntry', 'freeTicketsLimit', 'freeUntil',
    'hasPaidPackages', 'eventsOnly', 'isFree', 'isPaid', 'status', 'isClosed'];
function changes(before, after) {
    const out = {};
    for (const key of BUSINESS) {
        if (JSON.stringify(before && before[key]) !== JSON.stringify(after && after[key])) {
            out[key] = { from: before && before[key] === undefined ? null : before && before[key],
                to: after && after[key] === undefined ? null : after && after[key] };
        }
    }
    return out;
}
function record(db, type, actor, venue, event, target, extra = {}) {
    return { type, at: db.serverDate(), venueId: venue && venue._id || event && event.venueId || '',
        venueName: safe(venue && venue.name || event && event.venueName || ''),
        eventId: event && event._id || '', eventTitle: safe(event && event.title || ''),
        eventDate: event && event.date || '', startTime: event && event.startTime || '', endTime: event && event.endTime || '',
        actorId: actor && actor._id || '', actorName: safe(actor && actor.name || ''),
        actorRole: actor && actor.role || 'system', staffId: actor && actor.role === 'counter' ? actor._id : '',
        staffName: actor && actor.role === 'counter' ? safe(actor.name || '') : '',
        targetId: target && target._id || '', targetName: safe(target && target.name || ''),
        registrationId: extra.registrationId || '', guestId: extra.guestId || '',
        operationId: extra.operationId || '',
        before: extra.before || null, after: extra.after || null,
        sessionId: extra.sessionId || '', result: extra.result || 'success',
        details: extra.details || {}, reason: extra.reason || '' };
}
async function append(tx, db, type, actor, venue, event, target, extra = {}, recordId = id()) {
    // Record IDs are random per operation, stable across transaction retries.
    if ((await tx.collection(HISTORY).doc(recordId).get()).data)
        throw new Error('HISTORY_ID_COLLISION');
    await tx.collection(HISTORY).doc(recordId).set({ data: record(db, type, actor, venue, event, target, Object.assign({}, extra, { operationId: recordId })) });
    // Put late corrections back into the archive sweep atomically with the row.
    if (event && event._id && event.isClosed && type !== 'EVENT_DELETED')
        await tx.collection(EVENTS).doc(event._id).update({ data: { activityArchived: false } });
}
function stamp(value) {
    const v = value && value.$date !== undefined ? value.$date : value;
    return new Date(v || 0).getTime();
}
const pageSize = n => Math.min(50, Math.max(1, Number(n) || 20));
const offset = n => Math.max(0, Math.min(100000, Number(n) || 0));
const eventState = e => e.deleting ? 'Deleting' : e.status === 'cancelled' ? 'Cancelled'
    : (e.isClosed || e.status === 'closed' || ended(e)) ? 'Completed' : 'Active';
async function venuePage(db, request) {
    const size = pageSize(request.limit), skip = offset(request.offset);
    const rows = await db.collection('venues').orderBy('name', 'asc').skip(skip).limit(size).get();
    const result = await Promise.all((rows.data || []).map(async (v) => {
        const [events, latest, active, sessionEvent] = await Promise.all([
            db.collection('events').where({ venueId: v._id }).count(),
            db.collection('events').where({ venueId: v._id }).orderBy('date', 'desc').field({ date: true }).limit(1).get(),
            db.collection('events').where({ venueId: v._id, status: 'active', isClosed: db.command.neq(true) }).count(),
            v.counterSession && v.counterSession.eventId
                ? db.collection('events').doc(v.counterSession.eventId).get().catch(() => null) : null
        ]);
        return { id: v._id, name: v.name, photo: v.coverImage || v.logo || (v.galleryImages || [])[0] || '',
            eventCount: events.total, lastEventDate: (latest.data || [])[0]?.date || '',
            activeEvents: active.total,
            occupied: !!(v.counterSession && v.counterSession.version === (v.passwordVersion || 0) &&
                sessionEvent && sessionEvent.data && !ended(sessionEvent.data) &&
                (sessionEvent.data.venueId ? sessionEvent.data.venueId === v._id : sessionEvent.data.venueName === v.name)) };
    }));
    if (skip === 0) {
        const removed = await db.collection(HISTORY).where({ type: 'VENUE_DELETED' }).limit(1000).get();
        const known = new Set(result.map(v => v.id));
        for (const log of removed.data || []) {
            if (!log.venueId || known.has(log.venueId))
                continue;
            known.add(log.venueId);
            result.push({ id: log.venueId, name: log.venueName, photo: '', eventCount: 0,
                lastEventDate: '', activeEvents: 0, occupied: false, historical: true });
        }
    }
    if (skip === 0)
        result.unshift({ id: '__global__', name: 'Organisation', photo: '', eventCount: 0,
            lastEventDate: '', activeEvents: 0, occupied: false, global: true });
    return { success: true, data: result, hasMore: (rows.data || []).length === size,
        nextOffset: skip + (rows.data || []).length };
}
// Report 3 status shown on the Past Events list: read from the frozen report
// document, never from storage, so the list costs no extra round trip.
function activityStatus(report) {
    const activity = report && report.activityHistoryReport;
    const parts = activity && Array.isArray(activity.parts) ? activity.parts.length : 0;
    return { report3: !!(activity && activity.report3), historyRows: activity && activity.totals ? Number(activity.totals.history) || 0 : null,
        amendments: Math.max(0, parts - 1) };
}
async function eventPage(db, request) {
    const size = pageSize(request.limit), skip = offset(request.offset);
    const venueId = request.venueId;
    if (!venueId || typeof venueId !== 'string')
        return { success: false, message: 'Venue required' };
    const venue = (await db.collection('venues').doc(venueId).get().catch(() => null))?.data;
    const where = venue ? db.command.or([{ venueId }, { venueName: venue.name }]) : { venueId };
    const rows = await db.collection('events').where(where).orderBy('date', 'desc').skip(skip).limit(size).get();
    const result = await Promise.all((rows.data || []).map(async (e) => {
        const summary = await db.collection('reports').where({ eventId: e._id }).limit(1).get().catch(() => ({ data: [] }));
        const report = (summary.data || [])[0] || {};
        const frozen = e.archived && report.listReport && report.listReport.header;
        const activity = activityStatus(report);
        const _ = db.command;
        const [total, entered, noScan, cancellations] = await Promise.all([
            e.archived ? null : db.collection('registrations').where({ eventId: e._id }).count(),
            e.archived ? null : db.collection('registrations').where({ eventId: e._id, arrivedAt: _.neq(null) }).count(),
            e.archived ? null : db.collection('registrations').where(_.and([
                { eventId: e._id, arrivedAt: _.neq(null) },
                _.or([{ scannedAt: _.eq(null) }, { scannedAt: _.exists(false) }])
            ])).count(),
            db.collection(HISTORY).where({ eventId: e._id, type: 'GUEST_REGISTRATION_CANCELLED' }).count()
        ]);
        const archivedCancelled = report.activityHistoryReport && report.activityHistoryReport.totals &&
            report.activityHistoryReport.totals.byType ? Number(report.activityHistoryReport.totals.byType.GUEST_REGISTRATION_CANCELLED) || 0 : 0;
        return Object.assign({ id: e._id, title: e.title, date: e.date, startTime: e.startTime, endTime: e.endTime,
            status: eventState(e), venueId, venueName: e.venueName || venue && venue.name || '',
            totalGuests: e.archived ? (frozen ? frozen.total : null) : total.total,
            arrived: e.archived ? (frozen ? frozen.arrived : null) : entered.total,
            noScan: e.archived ? null : noScan.total, cancelled: archivedCancelled + (cancellations.total || 0), historical: !!e.archived },
        // After the archive is verified the live rows are deleted, so the cancelled
        // count comes from the archive totals plus whatever is still live.
        { closed: !!e.isClosed, activityArchived: !!e.activityArchived }, activity);
    }));
    if (skip === 0) {
        const deleted = await db.collection(HISTORY).where({ venueId, type: 'EVENT_DELETED' }).limit(1000).get();
        const seen = new Set(result.map(e => e.id));
        const gone = [];
        for (const log of deleted.data || []) {
            if (!log.eventId || seen.has(log.eventId))
                continue;
            seen.add(log.eventId);
            gone.push({ id: log.eventId, title: log.eventTitle, date: log.eventDate,
                startTime: log.startTime || '', endTime: log.endTime || '', status: 'Deleted',
                venueId, venueName: log.venueName, totalGuests: null, arrived: null,
                noScan: null, cancelled: null, historical: true, deleted: true, closed: true });
        }
        // A deleted event keeps its Report 3 (the archive is retained); look it up in one batch.
        const _ = db.command;
        const reports = new Map();
        for (let i = 0; i < gone.length; i += 100) {
            const res = await db.collection('reports').where({ _id: _.in(gone.slice(i, i + 100).map(g => 'r_' + g.id)) })
                .field({ _id: true, activityHistoryReport: true }).limit(100).get().catch(() => null);
            (res && res.data || []).forEach(doc => reports.set(doc._id.slice(2), doc));
        }
        gone.forEach(g => Object.assign(g, activityStatus(reports.get(g.id))));
        result.push(...gone);
        result.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    }
    return { success: true, data: result, hasMore: (rows.data || []).length === size,
        nextOffset: skip + (rows.data || []).length };
}
// ─── Timeline / sessions read model with archived rows ──────────────────────
// Archived rows (Report 3 parts, verified on load by activityArchive) are
// merged deliberately into the sorted result; the live collection alone is no
// longer the complete history once an event's rows were purged.
const SECURITY_TYPES = ['COUNTER_LOGIN_SUCCESS', 'COUNTER_LOGIN_DENIED', 'COUNTER_INVALID_PASSWORD', 'COUNTER_LOGOUT',
    'COUNTER_SESSION_EXPIRED', 'COUNTER_FORCE_LOGOUT', 'COUNTER_ACCESS_REVOKED', 'VENUE_PASSWORD_CHANGED'];
const LIVE_PAGE = 500;
const LIVE_MAX = 10000;
const newestFirst = (a, b) => stamp(b.at) - stamp(a.at) || String(a._id).localeCompare(String(b._id));
const oldestFirst = (a, b) => stamp(a.at) - stamp(b.at) || String(a._id).localeCompare(String(b._id));
const escapeRe = q => q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Same predicates the database query applies, evaluated in memory for archived rows.
function rowMatches(row, request, q) {
    if (request.role && request.role !== 'All') {
        if (request.role === 'Security') {
            if (SECURITY_TYPES.indexOf(row.type) === -1)
                return false;
        }
        else if ((row.actorRole || '') !== String(request.role).toLowerCase())
            return false;
    }
    const at = stamp(row.at);
    if (request.since || request.from) {
        if (at < new Date(request.since || request.from || 0).getTime())
            return false;
    }
    if (request.to) {
        if (at > new Date(request.to).getTime())
            return false;
    }
    if (q) {
        const re = new RegExp(escapeRe(q), 'i');
        if (![row.actorName, row.staffName, row.targetName, row.eventTitle].some(v => typeof v === 'string' && re.test(v)))
            return false;
    }
    return true;
}
// Bounded full read of the live side; reaching the bound is reported, never hidden.
async function collectLive(db, where, request) {
    const rows = [];
    let incomplete = false;
    for (let skip = 0;; skip += LIVE_PAGE) {
        const res = await db.collection(HISTORY).where(where).orderBy('at', request.since ? 'asc' : 'desc')
            .orderBy('_id', 'asc').skip(skip).limit(LIVE_PAGE).get();
        if (!res || !Array.isArray(res.data))
            throw new Error('HISTORY_UNREADABLE');
        rows.push(...res.data);
        if (res.data.length < LIVE_PAGE)
            break;
        if (rows.length >= LIVE_MAX) {
            incomplete = true;
            break;
        }
    }
    return { rows, incomplete };
}
function archiveMeta(archive) {
    const record = archive && archive.record;
    if (!record)
        return { ready: false, error: archive ? archive.error || null : null };
    const byType = record.totals && record.totals.byType || {};
    return { ready: !!(archive.ready && record.report3), error: archive.error || null,
        parts: record.parts.length, amendments: Math.max(0, record.parts.length - 1), purged: record.purged || 0,
        history: record.totals ? record.totals.history : null, sessions: record.totals ? record.totals.sessions : null,
        byType: Object.keys(byType).sort((a, b) => byType[b] - byType[a] || a.localeCompare(b)).slice(0, 8)
            .map(k => [k, byType[k]]), generatedAt: record.generatedAt || null };
}
async function timeline(db, request, archive) {
    const size = pageSize(request.limit), skip = offset(request.offset);
    if (archive && archive.record && !archive.ready)
        return { success: false, message: 'Activity archive unavailable' };
    if (typeof request.venueId !== 'string' || !request.venueId)
        return { success: false, message: 'Venue required' };
    let where = { venueId: request.venueId === '__global__' ? '' : request.venueId };
    if (request.eventId)
        where.eventId = request.eventId;
    else
        where.eventId = '';
    if (request.role && request.role !== 'All') {
        if (request.role === 'Security')
            where.type = db.command.in(SECURITY_TYPES);
        else
            where.actorRole = request.role.toLowerCase();
    }
    if (request.from || request.to || request.since) {
        where.at = db.command.gte(new Date(request.since || request.from || 0))
            .and(db.command.lte(new Date(request.to || Date.now())));
    }
    const q = String(request.search || '').trim().slice(0, 80);
    if (q) {
        const pattern = db.RegExp({ regexp: escapeRe(q), options: 'i' });
        where = db.command.and([where, db.command.or([
                { actorName: pattern }, { staffName: pattern }, { targetName: pattern }, { eventTitle: pattern }
            ])]);
    }
    // Venue / organisation timelines only ever listed venue-level rows (eventId ''),
    // which are never archived, so they keep the plain paged query.
    if (!request.eventId || !archive || !archive.rows.length) {
        const rows = await db.collection(HISTORY).where(where)
            .orderBy('at', request.since ? 'asc' : 'desc')
            .orderBy('_id', 'asc').skip(skip).limit(size).get();
        return Object.assign({ success: true, data: rows.data || [], hasMore: (rows.data || []).length === size,
            nextOffset: skip + (rows.data || []).length, serverNow: Date.now() }, request.eventId ? { archive: archiveMeta(archive), archivedRows: 0, incomplete: false } : {});
    }
    const archived = archive.rows.filter(row => row && rowMatches(row, request, q));
    const live = await collectLive(db, where, request);
    const byId = new Map();
    archived.forEach(row => byId.set(row._id, row));
    live.rows.forEach(row => byId.set(row._id, row)); // a live copy is the newer truth if both exist
    const rows = [...byId.values()].sort(request.since ? oldestFirst : newestFirst);
    const page = rows.slice(skip, skip + size);
    return { success: true, data: page, hasMore: skip + size < rows.length, nextOffset: skip + page.length,
        serverNow: Date.now(), archive: archiveMeta(archive), archivedRows: archived.length,
        liveRows: live.rows.length, incomplete: live.incomplete };
}
function clientSession(summary, archived, incomplete) {
    if (!summary)
        return null;
    return { sessionId: summary.sessionId, staffName: summary.staffName, venueName: summary.venueName,
        eventTitle: summary.eventTitle, startedAt: new Date(summary.startedAt).toISOString(),
        endedAt: summary.endedAt === null ? null : new Date(summary.endedAt).toISOString(),
        durationMinutes: summary.durationMinutes, endReason: summary.endReason, incomplete: !!incomplete,
        archived: !!archived, qr: summary.qr, manual: summary.manual, unchecked: summary.unchecked, removed: summary.removed };
}
// Counter sessions for a venue: archived sessions (final, from Report 3 parts)
// are merged with live logins; each listed session is summarised from its full
// log — archived rows plus any live rows written after the archive (e.g. a late
// logout), so an archived session never shows "Active" once it ended.
async function sessions(db, request, archive, summarizeSession) {
    const size = pageSize(request.limit), skip = offset(request.offset);
    const where = { type: 'COUNTER_LOGIN_SUCCESS' };
    if (request.venueId)
        where.venueId = request.venueId;
    const archivedList = archive && archive.sessions || [];
    const archivedIds = new Set(archivedList.map(s => s.sessionId));
    const live = await collectLive(db, where, {});
    const liveOnly = live.rows.filter(r => r.sessionId && !archivedIds.has(r.sessionId))
        .map(r => ({ sessionId: r.sessionId, startedAt: stamp(r.at), archived: false }));
    const merged = archivedList.map(s => ({ sessionId: s.sessionId, startedAt: s.startedAt, archived: true }))
        .concat(liveOnly).sort((a, b) => b.startedAt - a.startedAt || String(a.sessionId).localeCompare(String(b.sessionId)));
    const page = merged.slice(skip, skip + size);
    const _ = db.command;
    const liveLogs = new Map();
    for (let i = 0; i < page.length; i += 50) {
        const res = await db.collection(HISTORY).where({ sessionId: _.in(page.slice(i, i + 50).map(p => p.sessionId)) })
            .orderBy('at', 'desc').limit(1000).get();
        (res && res.data || []).forEach(row => {
            if (!liveLogs.has(row.sessionId))
                liveLogs.set(row.sessionId, []);
            liveLogs.get(row.sessionId).push(row);
        });
    }
    const data = [];
    for (const item of page) {
        const logs = liveLogs.get(item.sessionId) || [];
        const archivedLogs = item.archived && archive.sessionLogs ? archive.sessionLogs.get(item.sessionId) || [] : [];
        data.push(clientSession(summarizeSession(archivedLogs.concat(logs)), item.archived, logs.length >= 1000));
    }
    return { success: true, data: data.filter(Boolean), hasMore: skip + size < merged.length,
        nextOffset: skip + page.length, archivedOmitted: archive ? archive.omitted || 0 : 0, incomplete: live.incomplete };
}
