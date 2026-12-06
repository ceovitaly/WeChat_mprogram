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
exports.HISTORY_ACTIONS = void 0;
exports.handle = handle;
// Extracted verbatim from manageApplicationsV5/index.js (Stage 2 split).
// Activity history reads: verified archive parts merged with live rows.
const activityHistory = __importStar(require("./activityHistory"));
const activityArchive = __importStar(require("./activityArchive"));
const activityReport_1 = require("./activityReport");
exports.HISTORY_ACTIONS = ['historyVenues', 'historyEvents', 'historyTimeline', 'historySessions',
    'getEventActivityReport', 'getEventActivityReportFile', 'verifyActivityArchive'];
async function handle(ctx) {
    const { cloud, db, caller, event } = ctx;
    const { action, eventId } = event;
    if (caller.role !== 'admin')
        return { success: false, message: 'Forbidden' };
    try {
        // Read-only integrity check of a stored archive: parts, workbook, totals.
        if (action === 'verifyActivityArchive') {
            try {
                return Object.assign({ success: true }, await activityArchive.verifyEventArchive(cloud, db, eventId));
            }
            catch (e) {
                return { success: false, code: 'ARCHIVE_UNVERIFIED', message: 'Archive verification failed' };
            }
        }
        if (action === 'historyVenues')
            return await activityHistory.venuePage(db, event);
        if (action === 'historyEvents')
            return await activityHistory.eventPage(db, event);
        if (action === 'getEventActivityReport')
            return await (0, activityReport_1.serveActivityReport)(eventId, event);
        if (action === 'getEventActivityReportFile')
            return await (0, activityReport_1.serveActivityReportFile)(eventId, event);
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
    }
    catch (e) {
        console.warn('[history]', action, e && e.message);
        return { success: false, message: 'History unavailable' };
    }
}
