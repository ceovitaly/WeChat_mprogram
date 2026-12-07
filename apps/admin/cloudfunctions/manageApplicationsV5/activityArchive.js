"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ACTION_LABELS = exports.validEventId = exports.oldestFirst = exports.newestFirst = exports.PURGE_ENABLED = exports.MAX_ROWS = exports.HISTORY = void 0;
exports.stamp = stamp;
exports.collect = collect;
exports.readRecord = readRecord;
exports.publicRecord = publicRecord;
exports.archiveEvent = archiveEvent;
exports.archivedEventRows = archivedEventRows;
exports.archivedVenueRows = archivedVenueRows;
exports.verifiedReport3 = verifiedReport3;
exports.verifyEventArchive = verifyEventArchive;
exports.reportFileName = reportFileName;
exports.purgeLive = purgeLive;
exports.summarizeSession = summarizeSession;
exports.sessionSummaries = sessionSummaries;
// Report 3 — event activity archive.
//
// One closed event's operational history (counter_session_history rows with that
// eventId) is archived as immutable, content-addressed JSON parts in PRIVATE cloud
// storage, compiled into a real .xlsx (Report 3: Activity / Sessions / Summary),
// uploaded, downloaded again and verified (sha256, byte length, sheet row counts)
// BEFORE any live row is removed. Only then are the live rows deleted — and only
// by the exact _id list that was just verified, so a row written after the
// snapshot (a late correction) is never touched and is picked up by the next run.
//
// Guarantees relied on elsewhere:
//   * history rows are write-once (every writer uses doc(id).set on a unique id);
//   * the archive routine holds a short per-event lock on the event document, so
//     two runs (timer, close, amendment) cannot interleave their record writes;
//   * parts are keyed by content hash: re-running produces the same file and the
//     same record, so repeated archives and amendments are idempotent.
// Registrations are NOT part of this archive: published Wallet/Counter clients
// still read them directly, so they stay live until that contract is migrated.
const crypto = require('crypto');
const xlsx = require('./activityXlsx');
const HISTORY = 'counter_session_history';
exports.HISTORY = HISTORY;
const REPORTS = 'reports';
const EVENTS = 'events';
const PAGE = 200;
const MAX_ROWS = 10000; // per event snapshot; exceeding it fails closed
exports.MAX_ROWS = MAX_ROWS;
const LOCK_TTL_MS = 10 * 60 * 1000;
const PURGE_BATCH = 100;
const PART_CACHE_LIMIT = 40;
const FILE_CACHE_LIMIT = 4;
const FILE_CACHE_TTL_MS = 10 * 60 * 1000;
// Venue-wide reads merge at most this many archived events / rows; the rest are
// counted and reported as omitted so the UI can say so instead of going blank.
const VENUE_ARCHIVE_MAX_EVENTS = 15;
const VENUE_ARCHIVE_MAX_ROWS = 15000;
// V5 stage 4: keep live history regardless of the function environment.
// The archive is verified but cleanup remains OFF until a separately approved rollout.
const PURGE_ENABLED = false;
exports.PURGE_ENABLED = PURGE_ENABLED;
// Content-addressed ⇒ an instance-local cache can never serve stale data.
const PART_CACHE = new Map(); // 'fileID:sha256' → rows
const FILE_CACHE = new Map(); // 'fileID:sha256' → { at, bytes }
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const buffer = value => Buffer.isBuffer(value) ? value : Buffer.from(value || '');
const safeId = value => typeof value === 'string' && /^[\w-]{1,100}$/.test(value);
exports.validEventId = safeId;
const shaOk = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function stamp(value) {
    const v = value && typeof value === 'object' && value.$date !== undefined ? value.$date : value;
    const t = v instanceof Date ? v.getTime() : new Date(v || 0).getTime();
    return Number.isFinite(t) ? t : 0;
}
// Same ordering the timeline applies (at desc, _id asc) so merged sets stay uniform.
const newestFirst = (a, b) => stamp(b.at) - stamp(a.at) || String(a._id).localeCompare(String(b._id));
exports.newestFirst = newestFirst;
const oldestFirst = (a, b) => stamp(a.at) - stamp(b.at) || String(a._id).localeCompare(String(b._id));
exports.oldestFirst = oldestFirst;
const ACTION_LABELS = {
    EVENT_CREATED: 'created event', EVENT_UPDATED: 'updated event', EVENT_COMPLETED: 'completed event',
    EVENT_AUTO_COMPLETED: 'automatically completed event', EVENT_DELETED: 'deleted event',
    STAFF_ADDED: 'added employee', STAFF_REMOVED: 'removed employee', STAFF_ROLE_CHANGED: 'changed employee rights',
    VENUE_PASSWORD_CHANGED: 'changed venue password', GUEST_REGISTERED: 'joined the guest list',
    GUEST_SWITCHED: 'changed registration', GUEST_REGISTRATION_CANCELLED: 'cancelled registration',
    QR_CHECKIN: 'checked in via QR', QR_SCAN: 'scanned QR after check-in', MANUAL_CHECKIN: 'checked in guest',
    MANUAL_CHECKIN_NO_SCAN: 'checked in guest — NO SCAN', GUEST_UNCHECKED: 'removed arrival',
    REGISTRATION_REMOVED: 'removed registration', COUNTER_LOGIN_SUCCESS: 'logged into venue',
    COUNTER_ARRIVAL_CONFIRMED: 'confirmed arrival at venue', COUNTER_LOGIN_DENIED: 'was denied venue access',
    COUNTER_INVALID_PASSWORD: 'entered an invalid venue password', COUNTER_LOGOUT: 'logged out',
    COUNTER_SESSION_EXPIRED: 'session expired', COUNTER_EVENT_COMPLETED: 'session ended — event completed',
    COUNTER_FORCE_LOGOUT: 'ended Counter Session', COUNTER_ACCESS_REVOKED: 'revoked Counter access'
};
exports.ACTION_LABELS = ACTION_LABELS;
const SESSION_END_TYPES = ['COUNTER_LOGOUT', 'COUNTER_SESSION_EXPIRED', 'COUNTER_FORCE_LOGOUT',
    'COUNTER_EVENT_COMPLETED', 'COUNTER_ACCESS_REVOKED', 'VENUE_PASSWORD_CHANGED'];
// Deterministic JSON (sorted keys) so equal content always hashes equal.
function stable(value, depth = 0) {
    if (value === null || typeof value !== 'object')
        return value;
    if (value instanceof Date)
        return value.toISOString();
    if (Array.isArray(value))
        return depth > 6 ? ['…'] : value.map(v => stable(v, depth + 1));
    const out = {};
    Object.keys(value).sort().forEach(k => { out[k] = stable(value[k], depth + 1); });
    return out;
}
function compact(value) {
    if (value === null || value === undefined || value === '')
        return '';
    try {
        let s = JSON.stringify(stable(value));
        if (s.length > 2000)
            s = s.slice(0, 1999) + '…';
        return s;
    }
    catch (_) {
        return '';
    }
}
// ─── Live reads ─────────────────────────────────────────────────────────────
// True _id cursor pagination — no skip/offset, so rows written between pages
// can neither duplicate nor vanish from the snapshot. Reaching the ceiling
// throws: an archive must never be built from a partial scan.
async function collect(db, eventId) {
    const rows = [];
    const _ = db.command;
    let cursor = null;
    while (rows.length <= MAX_ROWS) {
        const res = await db.collection(HISTORY)
            .where(cursor === null ? { eventId } : { eventId, _id: _.gt(cursor) })
            .orderBy('_id', 'asc').limit(PAGE).get();
        if (!res || !Array.isArray(res.data))
            throw new Error('ARCHIVE_READ_FAILED');
        for (const row of res.data) {
            if (!row || typeof row._id !== 'string' || (cursor !== null && row._id <= cursor))
                throw new Error('ARCHIVE_READ_FAILED');
            rows.push(row);
            if (rows.length > MAX_ROWS)
                throw new Error('ARCHIVE_LIMIT_EXCEEDED');
            cursor = row._id;
        }
        if (res.data.length < PAGE)
            return rows;
    }
    throw new Error('ARCHIVE_LIMIT_EXCEEDED');
}
// `doc().get()` cannot tell "missing" from "outage" once caught; a where-query
// returns [] for a missing doc and throws for an outage, so the archive fails
// closed instead of silently rebuilding a record without its earlier parts.
async function readRecord(db, eventId) {
    if (!safeId(eventId))
        return null;
    const res = await db.collection(REPORTS).where({ _id: 'r_' + eventId }).limit(1).get();
    const doc = res && Array.isArray(res.data) ? res.data[0] : null;
    return doc || null;
}
async function readRecords(db, eventIds) {
    const out = new Map();
    const _ = db.command;
    for (let i = 0; i < eventIds.length; i += 100) {
        const ids = eventIds.slice(i, i + 100).map(id => 'r_' + id);
        const res = await db.collection(REPORTS).where({ _id: _.in(ids) }).limit(ids.length).get();
        (res && res.data || []).forEach(doc => { if (doc && doc.activityHistoryReport)
            out.set(doc._id.slice(2), doc); });
    }
    return out;
}
// ─── Parts ──────────────────────────────────────────────────────────────────
function validParts(record) {
    const parts = record && record.activityHistoryReport && record.activityHistoryReport.parts;
    return Array.isArray(parts) ? parts.filter(p => p && typeof p.fileID === 'string' && shaOk(p.sha256) &&
        Number.isFinite(Number(p.count)) && Number.isFinite(Number(p.bytes))) : [];
}
// Downloads a part and proves it is the archived content: byte length, sha256,
// row count and event scope all have to match the record.
async function loadPart(cloud, part, eventId, forceRead = false) {
    const key = part.fileID + ':' + part.sha256;
    if (!forceRead && PART_CACHE.has(key))
        return PART_CACHE.get(key);
    const res = await cloud.downloadFile({ fileID: part.fileID });
    const bytes = buffer(res && res.fileContent);
    if (bytes.length !== Number(part.bytes) || sha(bytes) !== part.sha256)
        throw new Error('ARCHIVE_HASH_MISMATCH');
    const data = JSON.parse(bytes.toString('utf8'));
    if (!Array.isArray(data) || data.length !== Number(part.count))
        throw new Error('ARCHIVE_COUNT_MISMATCH');
    if (data.some(row => !row || row.eventId !== eventId || !row._id))
        throw new Error('ARCHIVE_WRONG_EVENT');
    PART_CACHE.set(key, data);
    if (PART_CACHE.size > PART_CACHE_LIMIT)
        PART_CACHE.delete(PART_CACHE.keys().next().value);
    return data;
}
// Union of all parts in order; a later part overrides the same _id.
async function mergeParts(cloud, parts, eventId, forceRead = false) {
    const byId = new Map();
    for (const part of parts) {
        for (const row of await loadPart(cloud, part, eventId, forceRead))
            byId.set(row._id, row);
    }
    return [...byId.values()];
}
async function snapshotPart(cloud, eventId, rows) {
    const bytes = Buffer.from(JSON.stringify(rows));
    const digest = sha(bytes);
    // Unique content-addressed path: a retry can only overwrite a part with identical bytes.
    const cloudPath = 'event-archives/' + eventId + '/history-' + digest + '.json';
    const uploaded = await cloud.uploadFile({ cloudPath, fileContent: bytes });
    if (!uploaded || !uploaded.fileID)
        throw new Error('ARCHIVE_UPLOAD_FAILED');
    const part = { fileID: uploaded.fileID, sha256: digest, count: rows.length, bytes: bytes.length, archivedAt: new Date() };
    await loadPart(cloud, part, eventId); // read-back verification before it is trusted
    return part;
}
// ─── Report 3 workbook ──────────────────────────────────────────────────────
// One session's summary from its full log (archived and/or live rows).
function summarizeSession(logs) {
    const start = logs.find(r => r.type === 'COUNTER_LOGIN_SUCCESS');
    if (!start)
        return null;
    const finish = logs.slice().sort(newestFirst).find(r => SESSION_END_TYPES.indexOf(r.type) !== -1);
    return {
        sessionId: start.sessionId, staffName: start.actorName || start.staffName || '', venueName: start.venueName || '',
        eventTitle: start.eventTitle || '', startedAt: stamp(start.at), endedAt: finish ? stamp(finish.at) : null,
        durationMinutes: finish ? Math.max(0, Math.floor((stamp(finish.at) - stamp(start.at)) / 60000)) : null,
        endReason: finish && (finish.reason || finish.type) || 'Active',
        qr: logs.filter(r => r.type === 'QR_CHECKIN').length,
        manual: logs.filter(r => r.type === 'MANUAL_CHECKIN' || r.type === 'MANUAL_CHECKIN_NO_SCAN').length,
        unchecked: logs.filter(r => r.type === 'GUEST_UNCHECKED').length,
        removed: logs.filter(r => r.type === 'REGISTRATION_REMOVED').length
    };
}
function sessionSummaries(rows) {
    const bySession = new Map();
    rows.forEach(row => {
        if (!row || !row.sessionId)
            return;
        if (!bySession.has(row.sessionId))
            bySession.set(row.sessionId, []);
        bySession.get(row.sessionId).push(row);
    });
    const out = [];
    bySession.forEach(logs => { const s = summarizeSession(logs); if (s)
        out.push(s); });
    return out.sort((a, b) => b.startedAt - a.startedAt || String(a.sessionId).localeCompare(String(b.sessionId)));
}
function reportSheets(eventDoc, rows, parts, record) {
    const sorted = rows.slice().sort(oldestFirst);
    const activity = [['#', 'Time (Asia/Shanghai)', 'Type', 'Action', 'Result', 'Actor', 'Role', 'Staff', 'Target',
            'Event', 'Venue', 'Details', 'Before', 'After', 'Reason', 'Registration ID', 'Operation ID']];
    sorted.forEach((row, i) => activity.push([
        i + 1, { date: stamp(row.at) }, row.type || '',
        ACTION_LABELS[row.type] || String(row.type || '').replace(/_/g, ' ').toLowerCase(),
        row.result || 'success',
        row.actorName || row.adminName || '', row.actorRole || row.role || 'system', row.staffName || '',
        row.targetName || '', row.eventTitle || eventDoc.title || '', row.venueName || eventDoc.venueName || '',
        compact(row.details), compact(row.before), compact(row.after), row.reason || '',
        row.registrationId || '', row.operationId || ''
    ]));
    const sessions = sessionSummaries(sorted);
    const sessionRows = [['Staff', 'Event', 'Venue', 'Start (Asia/Shanghai)', 'End (Asia/Shanghai)', 'Duration (min)',
            'End reason', 'QR check-ins', 'Manual check-ins', 'Unchecked', 'Removed', 'Status']];
    sessions.forEach(s => sessionRows.push([
        s.staffName || 'Counter', s.eventTitle, s.venueName, { date: s.startedAt }, s.endedAt ? { date: s.endedAt } : '',
        s.durationMinutes === null ? '' : s.durationMinutes, s.endReason, s.qr, s.manual, s.unchecked, s.removed,
        s.endedAt ? 'Ended' : 'Open'
    ]));
    const byType = {};
    sorted.forEach(r => { const k = r.type || 'OTHER'; byType[k] = (byType[k] || 0) + 1; });
    const summary = [['Report 3 — Event activity archive', ''],
        ['Event', eventDoc.title || ''], ['Venue', eventDoc.venueName || ''], ['Event date', eventDoc.date || ''],
        ['Start', eventDoc.startTime || ''], ['End', eventDoc.endTime || ''],
        ['Closed at', eventDoc.closedAt ? { date: stamp(eventDoc.closedAt) } : ''],
        [], ['Activity records', sorted.length], ['Counter sessions', sessions.length],
        ['Archive parts', parts.length], ['Late amendments after first archive', Math.max(0, parts.length - 1)],
        ['Live rows deleted after verification', (record && record.purged) || 0],
        [], ['Activity by type', 'Count']];
    Object.keys(byType).sort((a, b) => byType[b] - byType[a] || a.localeCompare(b))
        .forEach(k => summary.push([k, byType[k]]));
    summary.push([], ['Archive part', 'Records', 'SHA-256', 'Archived at']);
    parts.forEach((p, i) => summary.push([i + 1, Number(p.count), p.sha256, p.archivedAt ? { date: stamp(p.archivedAt) } : '']));
    return [
        { name: 'Activity', rows: activity, widths: [6, 20, 28, 30, 10, 22, 10, 18, 22, 24, 18, 60, 30, 30, 20, 32, 32] },
        { name: 'Sessions', rows: sessionRows, widths: [18, 24, 18, 20, 20, 12, 24, 12, 14, 12, 10, 10] },
        { name: 'Summary', rows: summary, widths: [36, 72] }
    ];
}
async function buildReport3(cloud, eventId, eventDoc, rows, parts, record) {
    const built = xlsx.buildWorkbook(reportSheets(eventDoc, rows, parts, record));
    const digest = sha(built.bytes);
    const cloudPath = 'event-archives/' + eventId + '/report-3-' + digest + '.xlsx';
    const uploaded = await cloud.uploadFile({ cloudPath, fileContent: built.bytes });
    if (!uploaded || !uploaded.fileID)
        throw new Error('ARCHIVE_UPLOAD_FAILED');
    const back = await cloud.downloadFile({ fileID: uploaded.fileID });
    const bytes = buffer(back && back.fileContent);
    if (bytes.length !== built.bytes.length || sha(bytes) !== digest)
        throw new Error('ARCHIVE_HASH_MISMATCH');
    // Structural read-back: the stored file must still open and carry every sheet row.
    const sheetRows = xlsx.readSheetRowCounts(bytes);
    if (JSON.stringify(sheetRows) !== JSON.stringify(built.sheetRows))
        throw new Error('ARCHIVE_WORKBOOK_MISMATCH');
    return { fileID: uploaded.fileID, sha256: digest, bytes: bytes.length, rows: rows.length, sheets: sheetRows, generatedAt: new Date() };
}
// The stored workbook, re-verified on every served read (hash + structure).
async function verifiedReport3(cloud, record, forceRead = false) {
    const meta = record && record.report3;
    if (!meta || typeof meta.fileID !== 'string' || !shaOk(meta.sha256))
        throw new Error('ARCHIVE_REPORT_MISSING');
    const key = meta.fileID + ':' + meta.sha256;
    const hit = FILE_CACHE.get(key);
    if (!forceRead && hit && Date.now() - hit.at < FILE_CACHE_TTL_MS)
        return hit.bytes;
    const res = await cloud.downloadFile({ fileID: meta.fileID });
    const bytes = buffer(res && res.fileContent);
    if (bytes.length !== Number(meta.bytes) || sha(bytes) !== meta.sha256)
        throw new Error('ARCHIVE_HASH_MISMATCH');
    xlsx.readSheetRowCounts(bytes);
    FILE_CACHE.set(key, { at: Date.now(), bytes });
    if (FILE_CACHE.size > FILE_CACHE_LIMIT)
        FILE_CACHE.delete(FILE_CACHE.keys().next().value);
    return bytes;
}
function reportFileName(record) {
    const title = String(record && record.eventTitle || 'event').replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'event';
    const date = String(record && record.eventDate || '').replace(/[^0-9-]/g, '').slice(0, 10);
    return title + '_report-3' + (date ? '_' + date : '') + '.xlsx';
}
// ─── Archive run ────────────────────────────────────────────────────────────
async function acquireLock(db, eventId) {
    const lockId = crypto.randomBytes(8).toString('hex');
    const now = Date.now();
    try {
        return await db.runTransaction(async (tx) => {
            const ev = (await tx.collection(EVENTS).doc(eventId).get()).data;
            if (!ev || !ev.isClosed || ev.deleting)
                throw new Error('ARCHIVE_EVENT_UNAVAILABLE');
            const lock = ev.activityArchiveLock;
            if (lock && Number.isFinite(Number(lock.at)) && now - Number(lock.at) < LOCK_TTL_MS)
                throw new Error('ARCHIVE_BUSY');
            await tx.collection(EVENTS).doc(eventId).update({ data: { activityArchiveLock: { id: lockId, at: now } } });
            return { id: lockId, at: now };
        });
    }
    catch (e) {
        if (e.message === 'ARCHIVE_BUSY')
            return null;
        throw e;
    }
}
async function releaseLock(db, eventId, lockId) {
    const _ = db.command;
    await db.collection(EVENTS).where({ _id: eventId, 'activityArchiveLock.id': lockId })
        .update({ data: { activityArchiveLock: _.remove() } }).catch(() => { });
}
function freshRecord(doc, eventId, ev) {
    const prev = doc && doc.activityHistoryReport;
    const report3 = prev && prev.report3;
    return {
        version: 2, eventId, venueId: ev.venueId || '', venueName: ev.venueName || '',
        revision: Number(prev && prev.revision) || 0,
        eventTitle: ev.title || '', eventDate: ev.date || '',
        parts: validParts(doc),
        report3: report3 && typeof report3.fileID === 'string' && shaOk(report3.sha256) ? report3 : null,
        purged: Number(prev && prev.purged) || 0,
        firstArchivedAt: prev && prev.firstArchivedAt || new Date(),
        lastPurgedAt: prev && prev.lastPurgedAt || null,
        generatedAt: null, totals: null
    };
}
// `docExists` false → set-or-create; true → touch only our field, so
// listReport/promoterReport and everything else in the document stay as they
// are. Optimistic concurrency: the update only lands when the stored revision
// still matches the one this run read; anything else fails closed as
// ARCHIVE_RECORD_CONFLICT (live rows untouched; the next run repairs).
async function writeRecord(db, eventId, ev, record, docExists) {
    record.revision = (Number(record.revision) || 0) + 1;
    if (docExists) {
        const _ = db.command;
        const expected = record.revision - 1;
        const changed = await db.collection(REPORTS).where(expected > 0
            ? { _id: 'r_' + eventId, 'activityHistoryReport.revision': expected }
            : { _id: 'r_' + eventId, 'activityHistoryReport.revision': _.exists(false) })
            .update({ data: { activityHistoryReport: record } });
        if (!changed || !changed.stats || changed.stats.updated !== 1)
            throw new Error('ARCHIVE_RECORD_CONFLICT');
        return;
    }
    const data = { activityHistoryReport: record, eventId, eventTitle: ev.title || '',
        venueName: ev.venueName || '', eventDate: ev.date || '' };
    // Insert with a fixed _id: duplicate insert fails instead of replacing a
    // concurrent report. A later archive run can merge after re-reading it.
    try {
        await db.collection(REPORTS).add({ data: Object.assign({ _id: 'r_' + eventId }, data) });
    }
    catch (_) {
        throw new Error('ARCHIVE_RECORD_CONFLICT');
    }
}
// Standalone integrity check (read-only): re-downloads every part and the
// workbook, re-verifies hashes/counts/event scope, and compares the record's
// stored totals with the merged content. Never writes or deletes anything.
async function verifyEventArchive(cloud, db, eventId) {
    if (!safeId(eventId))
        throw new Error('ARCHIVE_INVALID_EVENT');
    const doc = await readRecord(db, eventId);
    const record = doc && doc.activityHistoryReport;
    if (!record)
        return { ok: false, code: 'ARCHIVE_RECORD_MISSING', eventId };
    const parts = validParts(doc);
    if (!parts.length)
        return { ok: false, code: 'ARCHIVE_INCOMPLETE', eventId };
    const rows = await mergeParts(cloud, parts, eventId, true); // bypass cache for integrity audit
    await verifiedReport3(cloud, record, true); // bypass workbook cache too
    const totals = summarize(rows);
    const stored = record.totals || null;
    const consistent = !stored || Number(stored.history) === totals.history;
    return Object.assign({ ok: consistent, eventId, revision: Number(record.revision) || 0,
        parts: parts.length, rows: rows.length, sessions: totals.sessions,
        report3Sha256: record.report3 ? record.report3.sha256 : null,
        purged: Number(record.purged) || 0 }, consistent ? {} : { code: 'ARCHIVE_TOTALS_DRIFT' });
}
// Deletes exactly the rows whose _id is in the verified snapshot. Compare on
// eventId too, so nothing outside this event can ever match.
async function purgeLive(db, eventId, rows) {
    const _ = db.command;
    let removed = 0;
    let remaining = 0;
    for (let i = 0; i < rows.length; i += PURGE_BATCH) {
        const ids = rows.slice(i, i + PURGE_BATCH).map(r => r._id);
        const selector = { eventId, _id: _.in(ids) };
        const res = await db.collection(HISTORY).where(selector).remove();
        removed += Number(res && res.stats && res.stats.removed) || 0;
        const left = await db.collection(HISTORY).where(selector).count();
        if (!left || typeof left.total !== 'number')
            throw new Error('ARCHIVE_PURGE_UNVERIFIED');
        remaining += left.total;
    }
    return { removed, remaining };
}
function summarize(rows) {
    const byType = {};
    rows.forEach(r => { const k = r.type || 'OTHER'; byType[k] = (byType[k] || 0) + 1; });
    return { history: rows.length, sessions: sessionSummaries(rows).length, byType };
}
// Full archive cycle for one closed event. Throws (and leaves live rows intact)
// on any upload, read-back or verification failure. The record is written before
// the purge, so a crash in between is repaired by the next run: the same live
// rows hash to the same part, which is already on record, and only the purge
// remains to be redone.
async function archiveEvent(cloud, db, eventId) {
    if (!safeId(eventId))
        throw new Error('ARCHIVE_INVALID_EVENT');
    const evRes = await db.collection(EVENTS).where({ _id: eventId }).limit(1).get();
    const ev = evRes && Array.isArray(evRes.data) ? evRes.data[0] : null;
    if (!ev)
        throw new Error('ARCHIVE_EVENT_MISSING');
    if (ev.deleting)
        throw new Error('ARCHIVE_EVENT_DELETING');
    if (!ev.isClosed)
        throw new Error('ARCHIVE_EVENT_OPEN');
    const lock = await acquireLock(db, eventId);
    if (!lock)
        throw new Error('ARCHIVE_BUSY');
    try {
        const existing = await readRecord(db, eventId);
        const record = freshRecord(existing, eventId, ev);
        const live = await collect(db, eventId);
        let added = false;
        if (live.length || !record.parts.length) {
            const part = await snapshotPart(cloud, eventId, live);
            // Same digest already on record = these rows were archived before (an earlier
            // purge did not finish); nothing to add, the purge below completes the job.
            if (!record.parts.some(p => p.sha256 === part.sha256)) {
                record.parts.push(part);
                added = true;
            }
        }
        const rows = await mergeParts(cloud, record.parts, eventId);
        const archivedIds = new Set(rows.map(r => r._id));
        if (live.some(row => !archivedIds.has(row._id)))
            throw new Error('ARCHIVE_INCOMPLETE');
        record.totals = summarize(rows);
        if (added || !record.report3)
            record.report3 = await buildReport3(cloud, eventId, ev, rows, record.parts, record);
        await verifiedReport3(cloud, record);
        record.generatedAt = new Date();
        await writeRecord(db, eventId, ev, record, !!existing);
        let purged = 0;
        let remaining = 0;
        if (PURGE_ENABLED && live.length) {
            const result = await purgeLive(db, eventId, live);
            purged = result.removed;
            remaining = result.remaining;
            record.purged = (record.purged || 0) + purged;
            if (purged)
                record.lastPurgedAt = new Date();
            await writeRecord(db, eventId, ev, record, true);
        }
        const pending = await db.collection(HISTORY).where({ eventId }).count();
        if (!pending || typeof pending.total !== 'number')
            throw new Error('ARCHIVE_PENDING_UNVERIFIED');
        remaining = pending.total;
        const _ = db.command;
        const marked = await db.collection(EVENTS).where({ _id: eventId, 'activityArchiveLock.id': lock.id }).update({ data: {
                activityArchived: PURGE_ENABLED ? remaining === 0 : remaining === live.length,
                activityArchivedAt: db.serverDate(), activityParts: record.parts.length,
                activityPurged: record.purged, activityLiveRows: remaining, updatedAt: db.serverDate()
            } });
        if (!marked || !marked.stats || marked.stats.updated !== 1)
            throw new Error('ARCHIVE_LOCK_LOST');
        return { ok: true, record, purged, remaining, added, live: live.length, purgeEnabled: PURGE_ENABLED };
    }
    finally {
        await releaseLock(db, eventId, lock.id);
    }
}
// ─── Read model for the History UI ──────────────────────────────────────────
// Event scope: the whole archive (all parts, verified on load) or nothing.
// A record that cannot be read is reported, never silently replaced by live rows.
async function archivedEventRows(cloud, db, eventId) {
    if (!safeId(eventId))
        return { record: null, rows: [], ready: false, error: null };
    let doc;
    try {
        doc = await readRecord(db, eventId);
    }
    catch (e) {
        return { record: null, rows: [], ready: false, error: 'ARCHIVE_UNREADABLE' };
    }
    if (!doc || !doc.activityHistoryReport)
        return { record: null, rows: [], ready: false, error: null };
    const record = doc.activityHistoryReport;
    const parts = validParts(doc);
    if (!parts.length || !record.report3)
        return { record, rows: [], ready: false, error: 'ARCHIVE_INCOMPLETE' };
    try {
        return { record, rows: await mergeParts(cloud, parts, eventId), ready: true, error: null };
    }
    catch (e) {
        return { record, rows: [], ready: false, error: e.message || 'ARCHIVE_UNVERIFIED' };
    }
}
// Venue scope: most recently archived events first, within fixed bounds; the
// number of archived events left out is returned so the UI can label the view.
async function archivedVenueRows(cloud, db, venueId, venueName) {
    const _ = db.command;
    let where = { activityArchived: true };
    if (venueId) {
        let name = venueName || '';
        if (!name) {
            const venue = await db.collection('venues').doc(venueId).get().catch(() => null);
            name = venue && venue.data && venue.data.name || '';
        }
        where = _.and([{ activityArchived: true }, _.or([{ venueId }].concat(name ? [{ venueName: name }] : []))]);
    }
    const res = await db.collection(EVENTS).where(where).orderBy('activityArchivedAt', 'desc')
        .limit(VENUE_ARCHIVE_MAX_EVENTS + 1).field({ _id: true }).get();
    const ids = (res && res.data || []).map(e => e._id);
    const chosen = ids.slice(0, VENUE_ARCHIVE_MAX_EVENTS);
    const records = await readRecords(db, chosen);
    const rows = [];
    const sessionLogs = new Map();
    let used = 0;
    for (const id of chosen) {
        const doc = records.get(id);
        const parts = validParts(doc);
        if (!doc || !parts.length)
            continue;
        const part = await mergeParts(cloud, parts, id);
        if (used + part.length > VENUE_ARCHIVE_MAX_ROWS)
            break;
        rows.push(...part);
        used += part.length;
        part.forEach(row => {
            if (!row.sessionId)
                return;
            if (!sessionLogs.has(row.sessionId))
                sessionLogs.set(row.sessionId, []);
            sessionLogs.get(row.sessionId).push(row);
        });
    }
    const sessions = [];
    sessionLogs.forEach(logs => { const s = summarizeSession(logs); if (s)
        sessions.push(s); });
    return { rows, sessionLogs, sessions, events: chosen.length, omitted: Math.max(0, ids.length - VENUE_ARCHIVE_MAX_EVENTS) };
}
function publicRecord(record) {
    if (!record)
        return null;
    return {
        version: record.version, eventId: record.eventId, eventTitle: record.eventTitle, venueId: record.venueId,
        venueName: record.venueName, eventDate: record.eventDate, totals: record.totals || null,
        parts: record.parts.length, amendments: Math.max(0, record.parts.length - 1), purged: record.purged || 0,
        firstArchivedAt: record.firstArchivedAt || null, generatedAt: record.generatedAt || null,
        lastPurgedAt: record.lastPurgedAt || null,
        report3: record.report3 ? { sha256: record.report3.sha256, bytes: record.report3.bytes, rows: record.report3.rows,
            sheets: record.report3.sheets, generatedAt: record.report3.generatedAt } : null
    };
}
