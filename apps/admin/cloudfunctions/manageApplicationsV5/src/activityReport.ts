// Extracted verbatim from manageApplicationsV5/index.js (Stage 2 split).
// Report 3 (activity archive): refresh, timer sweep and authenticated serving.
import { cloud, db } from './runtime';
import * as activityArchive from './activityArchive';
// Report 3 archive for one closed event (activityArchive.archiveEvent): snapshot
// the live history rows → build the XLSX → upload → download and verify →
// record it → only then delete exactly those verified rows. Never throws; the
// result says whether the archive exists and what was purged.
export async function refreshActivityReport(eventId): Promise<any> {
  try {
    const result = await activityArchive.archiveEvent(cloud, db, eventId);
    console.log('[activity-archive]', JSON.stringify({ eventId, purged: result.purged, remaining: result.remaining,
      added: result.added, parts: result.record.parts.length, purgeEnabled: result.purgeEnabled }));
    return Object.assign({ ok: true }, result);
  } catch (e) {
    console.warn('[activity-archive] deferred', eventId, e && e.message);
    return { ok: false, code: 'ARCHIVE_FAILED' };
  }
}
// Timer sweep (server-only invocation, see exports.main). Registrations are
// retained — published Wallet/Counter clients still read them directly — so the
// sweep archives, verifies and then removes only each closed event's operational
// history rows. Bounded per run; an event that keeps failing is backed off for a
// day so it cannot starve the rest of the queue.
export async function archiveClosedEvents(db) {
  const started = Date.now();
  const _ = db.command;
  const res = await db.collection('events').where(_.and([
    { isClosed: true }, { activityArchived: _.neq(true) }, { deleting: _.neq(true) },
    _.or([{ activityArchiveError: _.exists(false) }, { 'activityArchiveError.at': _.lt(started - 86400000) }])
  ])).orderBy('closedAt', 'asc').limit(20).field({ _id: true }).get();
  const ids = (res && Array.isArray(res.data) ? res.data : []).map(e => e._id);
  let archived = 0, deferred = 0, purged = 0;
  for (const eventId of ids) {
    if (Date.now() - started > 35000) { deferred++; continue; }
    const r = await refreshActivityReport(eventId);
    if (r.ok) { archived++; purged += r.purged; continue; }
    deferred++;
    if (r.code !== 'ARCHIVE_BUSY') {
      await db.collection('events').doc(eventId).update({ data: { activityArchiveError: { code: r.code, at: Date.now() } } }).catch(() => {});
    }
  }
  return { success: true, candidates: ids.length, archived, deferred, purged, registrationsRetained: true };
}
// Paged archive read for the History UI (admin only). The archived rows are the
// verified Report 3 parts; rows still live (written after the last archive run,
// or left behind by a failed purge) are merged on top. A closed event without an
// archive gets one now; anything that cannot be verified is refused — the live
// timeline is never passed off as the complete archive.
export async function serveActivityReport(eventId, request) {
  if (!activityArchive.validEventId(eventId)) return { success: false, message: 'Forbidden' };
  let archive = await activityArchive.archivedEventRows(cloud, db, eventId);
  const liveCount = await db.collection(activityArchive.HISTORY).where({ eventId }).count();
  if (!liveCount || typeof liveCount.total !== 'number') return { success: false, message: 'Activity archive unavailable', code: 'ARCHIVE_READ_FAILED' };
  const archivedEvent = archive.record && archive.ready
    ? (await db.collection('events').doc(eventId).get()).data : null;
  if (archive.record && archive.ready &&
      (request.refresh === true || archivedEvent && archivedEvent.activityArchived === false ||
       activityArchive.PURGE_ENABLED && liveCount.total > 0)) {
    await refreshActivityReport(eventId);
    archive = await activityArchive.archivedEventRows(cloud, db, eventId);
  }
  if (!archive.record) {
    const evRes = await db.collection('events').where({ _id: eventId }).limit(1).get();
    const ev = evRes && Array.isArray(evRes.data) ? evRes.data[0] : null;
    if (!ev || !ev.isClosed || ev.deleting) return { success: false, message: 'Event is not closed' };
    const r = await refreshActivityReport(eventId);
    if (!r.ok) return { success: false, message: 'Activity archive unavailable', code: r.code };
    archive = await activityArchive.archivedEventRows(cloud, db, eventId);
  }
  if (!archive.ready) return { success: false, message: 'Activity archive unavailable', code: archive.error || 'ARCHIVE_INCOMPLETE' };
  const byId = new Map(archive.rows.slice().sort(activityArchive.newestFirst).map(r => [r._id, r]));
  const live = await activityArchive.collect(db, eventId);
  live.forEach(r => byId.set(r._id, r));
  const merged = [...byId.values()].sort(activityArchive.newestFirst);
  const offset = Math.max(0, Math.min(100000, Number(request.offset) || 0));
  const limit = Math.max(1, Math.min(50, Number(request.limit) || 20));
  return { success: true, report: activityArchive.publicRecord(archive.record), data: merged.slice(offset, offset + limit),
    nextOffset: offset + Math.min(limit, Math.max(0, merged.length - offset)), hasMore: offset + limit < merged.length,
    total: merged.length, archivedRows: archive.rows.length, liveRows: live.length };
}
// Report 3 as the stored workbook, in base64 chunks through this authenticated
// action: the file never becomes client-downloadable and no fileID is exposed.
// Every chunk is served from a copy that was re-downloaded and re-verified.
const ACTIVITY_REPORT_CHUNK = 384 * 1024;
export async function serveActivityReportFile(eventId, request) {
  if (!activityArchive.validEventId(eventId)) return { success: false, message: 'Forbidden' };
  if (!request.offset) {
    const refreshed = await serveActivityReport(eventId, { refresh: false });
    if (!refreshed.success) return refreshed;
  }
  const archive = await activityArchive.archivedEventRows(cloud, db, eventId);
  if (!archive.ready || !archive.record) return { success: false, message: 'Report 3 unavailable', code: archive.error || 'ARCHIVE_MISSING' };
  const bytes = await activityArchive.verifiedReport3(cloud, archive.record);
  if (bytes.length > 16 * 1024 * 1024) return { success: false, message: 'Report 3 too large to transfer' };
  const offset = Math.max(0, Math.min(bytes.length, Number(request.offset) || 0));
  const end = Math.min(bytes.length, offset + ACTIVITY_REPORT_CHUNK);
  return { success: true, data: bytes.slice(offset, end).toString('base64'), offset, nextOffset: end,
    total: bytes.length, done: end >= bytes.length, fileName: activityArchive.reportFileName(archive.record),
    sha256: archive.record.report3.sha256 };
}
