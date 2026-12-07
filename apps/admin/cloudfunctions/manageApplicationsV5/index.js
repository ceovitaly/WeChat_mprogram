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
exports.main = void 0;
// cheap call. Timer invocations carry no caller identity, so this runs
// BEFORE the staff gate below.
// A REAL timer invocation carries no caller identity; a client call does
// (OPENID/FROM_OPENID) — so a spoofed {Type:'Timer'} payload from the app
// side falls through to the auth gate instead of running the archival.
const runtime_1 = require("./runtime");
const auth_1 = require("./auth");
const counterActions = __importStar(require("./counterActions"));
const history_1 = require("./history");
const activityReport_1 = require("./activityReport");
const files_1 = require("./files");
const guests_1 = require("./guests");
const events_1 = require("./events");
const registrations_1 = require("./registrations");
const promoters_1 = require("./promoters");
const venues_1 = require("./venues");
const reports_1 = require("./reports");
const team_1 = require("./team");
const crypto = __importStar(require("crypto"));
const handle = async (event, context) => {
    const wxCtx = runtime_1.cloud.getWXContext();
    if ((event.Type === 'Timer' || event.triggerName) && !wxCtx.OPENID && !wxCtx.FROM_OPENID) {
        return (0, activityReport_1.archiveClosedEvents)(runtime_1.db);
    }
    const action = event.action;
    const caller = await (0, auth_1.getCallerStaff)(runtime_1.db);
    if (!caller) {
        return { success: false, message: 'Unauthorized' };
    }
    if (caller.role !== 'admin' && !auth_1.COUNTER_ALLOWED_ACTIONS.includes(action)) {
        return { success: false, message: 'Forbidden' };
    }
    const ctx = { cloud: runtime_1.cloud, db: runtime_1.db, caller, event, context };
    // Phase A — resolved before the Counter session-scope gate (original order).
    if (action === 'getAssignedEvent')
        return counterActions.getAssignedEvent(ctx);
    if (history_1.HISTORY_ACTIONS.includes(action))
        return (0, history_1.handle)(ctx);
    if (action === 'beginCounterSession')
        return counterActions.begin(ctx);
    if (action === 'prepareCounterVenue')
        return counterActions.prepareVenue(ctx);
    if (action === 'heartbeatCounterSession')
        return counterActions.heartbeat(ctx);
    if (action === 'restoreCounterSession')
        return counterActions.restore(ctx);
    if (action === 'endCounterSession')
        return counterActions.end(ctx);
    if (action === 'getCounterSession' || action === 'forceCounterLogout')
        return counterActions.venueSession(ctx);
    // Counter session-scope gate for every remaining action.
    if (caller.role === 'counter' && action !== 'beginCounterSession') {
        const denied = await counterActions.enforceScope(ctx);
        if (denied)
            return denied;
    }
    // Phase B — independent actions.
    if (action === 'getTempFileURLs')
        return (0, files_1.getTempFileURLs)(ctx);
    if (action === 'getAllGuests')
        return (0, guests_1.getAllGuests)(ctx);
    if (action === 'getGuestsPage')
        return (0, guests_1.getGuestsPage)(ctx);
    if (action === 'getPromoterGuestCounts')
        return (0, guests_1.getPromoterGuestCounts)(ctx);
    if (action === 'getEvents')
        return (0, events_1.getEvents)(ctx);
    if (action === 'getRegistrations')
        return (0, registrations_1.getRegistrations)(ctx);
    if (action === 'getEventPromoters')
        return (0, registrations_1.getEventPromoters)(ctx);
    if (action === 'getPromoterGuests')
        return (0, registrations_1.getPromoterGuests)(ctx);
    if (action === 'getPromoters')
        return (0, promoters_1.getPromoters)(ctx);
    if (action === 'updatePromoterStatus')
        return (0, promoters_1.updatePromoterStatus)(ctx);
    if (action === 'updatePromoter')
        return (0, promoters_1.updatePromoter)(ctx);
    if (action === 'deletePromoter')
        return (0, promoters_1.deletePromoter)(ctx);
    if (action === 'issueCheckinToken')
        return counterActions.issueCheckinToken(ctx);
    if (action === 'markAttendance')
        return counterActions.markAttendance(ctx);
    if (action === 'saveEvent')
        return (0, events_1.saveEvent)(ctx);
    if (action === 'deleteEvent')
        return (0, events_1.deleteEvent)(ctx);
    if (action === 'uncheckGuest')
        return (0, registrations_1.uncheckGuest)(ctx);
    if (action === 'createPromoter')
        return (0, promoters_1.createPromoter)(ctx);
    if (action === 'verifyVenuePassword')
        return (0, venues_1.verifyVenuePassword)(ctx);
    if (action === 'getVenues')
        return (0, venues_1.getVenues)(ctx);
    if (action === 'updateVenueGallery')
        return (0, venues_1.updateVenueGallery)(ctx);
    if (action === 'saveVenue')
        return (0, venues_1.saveVenue)(ctx);
    if (action === 'deleteVenue')
        return (0, venues_1.deleteVenue)(ctx);
    if (action === 'cleanupOrphanRegistrations')
        return (0, registrations_1.cleanupOrphanRegistrations)(ctx);
    if (action === 'dedupeRegistrations')
        return (0, registrations_1.dedupeRegistrations)(ctx);
    if (action === 'backfillGuestNames')
        return (0, registrations_1.backfillGuestNames)(ctx);
    if (action === 'backfillPhoneKeys')
        return (0, registrations_1.backfillPhoneKeys)(ctx);
    if (action === 'deleteGuest')
        return (0, guests_1.deleteGuest)(ctx);
    if (action === 'closeEvent')
        return (0, events_1.closeEvent)(ctx);
    if (action === 'cleanupClosedEventImages')
        return (0, events_1.cleanupClosedEventImages)(ctx);
    if (action === 'getEventReport')
        return (0, reports_1.getEventReport)(ctx);
    if (action === 'updateGuestPromoter')
        return (0, guests_1.updateGuestPromoter)(ctx);
    if (action === 'getTeamCounts')
        return (0, team_1.getTeamCounts)(ctx);
    if (action === 'getEventsWithGuestCounts')
        return (0, events_1.getEventsWithGuestCounts)(ctx);
    return { success: false, message: 'Unknown action' };
};
const main = async (event, context) => {
    const requestId = typeof context?.requestId === 'string' && /^[\w-]{1,128}$/.test(context.requestId)
        ? context.requestId : crypto.randomBytes(12).toString('hex');
    const operation = typeof event?.action === 'string' && /^[a-zA-Z]{1,64}$/.test(event.action)
        ? event.action : 'unknown';
    try {
        const response = await handle(event || {}, context);
        if (!response || response.success !== false)
            return response;
        const message = response.error ? 'Operation unavailable. Please retry.' : response.message || 'Operation unavailable';
        const { error, ...safe } = response;
        return { ...safe, code: typeof safe.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(safe.code)
                ? safe.code : 'OPERATION_FAILED', module: 'manageApplicationsV5',
            operation, requestId, message, diagnosticMessage: message };
    }
    catch (_) {
        console.error('[manageApplicationsV5] request failed', requestId, operation);
        return { success: false, code: 'OPERATION_UNAVAILABLE', module: 'manageApplicationsV5',
            operation, requestId, message: 'Operation unavailable. Please retry.',
            diagnosticMessage: 'Operation unavailable. Please retry.' };
    }
};
exports.main = main;
