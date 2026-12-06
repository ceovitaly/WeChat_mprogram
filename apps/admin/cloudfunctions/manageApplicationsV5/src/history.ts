// Extracted verbatim from manageApplicationsV5/index.js (Stage 2 split).
// Activity history reads: verified archive parts merged with live rows.
import * as activityHistory from './activityHistory';
import * as activityArchive from './activityArchive';
import { serveActivityReport, serveActivityReportFile } from './activityReport';
import type { ActionContext } from './types';
export const HISTORY_ACTIONS = ['historyVenues', 'historyEvents', 'historyTimeline', 'historySessions',
  'getEventActivityReport', 'getEventActivityReportFile', 'verifyActivityArchive'];
export async function handle(ctx: ActionContext): Promise<any> {
  const { cloud, db, caller, event } = ctx;
  const { action, eventId } = event;
  if (caller.role !== 'admin') return { success: false, message: 'Forbidden' };
  try {
    // Read-only integrity check of a stored archive: parts, workbook, totals.
    if (action === 'verifyActivityArchive') {
      try { return Object.assign({ success: true }, await activityArchive.verifyEventArchive(cloud, db, eventId)); }
      catch (e) { return { success: false, code: 'ARCHIVE_UNVERIFIED', message: 'Archive verification failed' }; }
    }
    if (action === 'historyVenues') return await activityHistory.venuePage(db, event);
    if (action === 'historyEvents') return await activityHistory.eventPage(db, event);
    if (action === 'getEventActivityReport') return await serveActivityReport(eventId, event);
    if (action === 'getEventActivityReportFile') return await serveActivityReportFile(eventId, event);
    // Archived sessions (Report 3 parts) for the venue's most recently archived
    // events are merged with live ones; the bound is reported as archivedOmitted.
    if (action === 'historySessions') {
      const archive = await activityArchive.archivedVenueRows(cloud, db, event.venueId === '__global__' ? '' : event.venueId, '');
      return await activityHistory.sessions(db, event, archive, activityArchive.summarizeSession);
    }
    // Event timeline: verified archive parts merged with the live rows.
    const archive = event.eventId ? await activityArchive.archivedEventRows(cloud, db, event.eventId) : null;
    let timelineRequest = event;
    if (event.eventId && !event.venueId) {
      const ev = await db.collection('events').doc(event.eventId).get();
      timelineRequest = { ...event, venueId: ev && ev.data && ev.data.venueId || archive && archive.record && archive.record.venueId || '' };
    }
    return await activityHistory.timeline(db, timelineRequest, archive);
  } catch (e) {
    console.warn('[history]', action, e && e.message);
    return { success: false, message: 'History unavailable' };
  }
}
