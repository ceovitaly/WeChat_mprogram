  // cheap call. Timer invocations carry no caller identity, so this runs
  // BEFORE the staff gate below.
  // A REAL timer invocation carries no caller identity; a client call does
  // (OPENID/FROM_OPENID) — so a spoofed {Type:'Timer'} payload from the app
  // side falls through to the auth gate instead of running the archival.
import { cloud, db } from './runtime';
import { getCallerStaff, COUNTER_ALLOWED_ACTIONS } from './auth';
import type { ActionContext } from './types';
import * as counterActions from './counterActions';
import { HISTORY_ACTIONS, handle as handleHistory } from './history';
import { archiveClosedEvents } from './activityReport';
import { getTempFileURLs } from './files';
import { getAllGuests, getGuestsPage, getPromoterGuestCounts, deleteGuest, updateGuestPromoter } from './guests';
import { getEvents, saveEvent, deleteEvent, closeEvent, cleanupClosedEventImages, getEventsWithGuestCounts } from './events';
import { getRegistrations, getEventPromoters, getPromoterGuests, uncheckGuest, cleanupOrphanRegistrations,
  dedupeRegistrations, backfillGuestNames, backfillPhoneKeys } from './registrations';
import { getPromoters, updatePromoterStatus, updatePromoter, deletePromoter, createPromoter } from './promoters';
import { verifyVenuePassword, getVenues, updateVenueGallery, saveVenue, deleteVenue } from './venues';
import { getEventReport } from './reports';
import { getTeamCounts } from './team';

export const main = async (event: any, context: any): Promise<any> => {
  const wxCtx = cloud.getWXContext();
  if ((event.Type === 'Timer' || event.triggerName) && !wxCtx.OPENID && !wxCtx.FROM_OPENID) {
    return archiveClosedEvents(db);
  }

  const action = event.action;
  const caller = await getCallerStaff(db);
  if (!caller) {
    return { success: false, message: 'Unauthorized' };
  }
  if (caller.role !== 'admin' && !COUNTER_ALLOWED_ACTIONS.includes(action)) {
    return { success: false, message: 'Forbidden' };
  }
  const ctx: ActionContext = { cloud, db, caller, event, context };

  // Phase A — resolved before the Counter session-scope gate (original order).
  if (action === 'getAssignedEvent') return counterActions.getAssignedEvent(ctx);
  if (HISTORY_ACTIONS.includes(action)) return handleHistory(ctx);
  if (action === 'beginCounterSession') return counterActions.begin(ctx);
  if (action === 'prepareCounterVenue') return counterActions.prepareVenue(ctx);
  if (action === 'heartbeatCounterSession') return counterActions.heartbeat(ctx);
  if (action === 'restoreCounterSession') return counterActions.restore(ctx);
  if (action === 'endCounterSession') return counterActions.end(ctx);
  if (action === 'getCounterSession' || action === 'forceCounterLogout') return counterActions.venueSession(ctx);

  // Counter session-scope gate for every remaining action.
  if (caller.role === 'counter' && action !== 'beginCounterSession') {
    const denied = await counterActions.enforceScope(ctx);
    if (denied) return denied;
  }

  // Phase B — independent actions.
  if (action === 'getTempFileURLs') return getTempFileURLs(ctx);
  if (action === 'getAllGuests') return getAllGuests(ctx);
  if (action === 'getGuestsPage') return getGuestsPage(ctx);
  if (action === 'getPromoterGuestCounts') return getPromoterGuestCounts(ctx);
  if (action === 'getEvents') return getEvents(ctx);
  if (action === 'getRegistrations') return getRegistrations(ctx);
  if (action === 'getEventPromoters') return getEventPromoters(ctx);
  if (action === 'getPromoterGuests') return getPromoterGuests(ctx);
  if (action === 'getPromoters') return getPromoters(ctx);
  if (action === 'updatePromoterStatus') return updatePromoterStatus(ctx);
  if (action === 'updatePromoter') return updatePromoter(ctx);
  if (action === 'deletePromoter') return deletePromoter(ctx);
  if (action === 'issueCheckinToken') return counterActions.issueCheckinToken(ctx);
  if (action === 'markAttendance') return counterActions.markAttendance(ctx);
  if (action === 'saveEvent') return saveEvent(ctx);
  if (action === 'deleteEvent') return deleteEvent(ctx);
  if (action === 'uncheckGuest') return uncheckGuest(ctx);
  if (action === 'createPromoter') return createPromoter(ctx);
  if (action === 'verifyVenuePassword') return verifyVenuePassword(ctx);
  if (action === 'getVenues') return getVenues(ctx);
  if (action === 'updateVenueGallery') return updateVenueGallery(ctx);
  if (action === 'saveVenue') return saveVenue(ctx);
  if (action === 'deleteVenue') return deleteVenue(ctx);
  if (action === 'cleanupOrphanRegistrations') return cleanupOrphanRegistrations(ctx);
  if (action === 'dedupeRegistrations') return dedupeRegistrations(ctx);
  if (action === 'backfillGuestNames') return backfillGuestNames(ctx);
  if (action === 'backfillPhoneKeys') return backfillPhoneKeys(ctx);
  if (action === 'deleteGuest') return deleteGuest(ctx);
  if (action === 'closeEvent') return closeEvent(ctx);
  if (action === 'cleanupClosedEventImages') return cleanupClosedEventImages(ctx);
  if (action === 'getEventReport') return getEventReport(ctx);
  if (action === 'updateGuestPromoter') return updateGuestPromoter(ctx);
  if (action === 'getTeamCounts') return getTeamCounts(ctx);
  if (action === 'getEventsWithGuestCounts') return getEventsWithGuestCounts(ctx);

  return { success: false, message: 'Unknown action' };
};
