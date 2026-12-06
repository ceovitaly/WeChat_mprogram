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
exports.verifyVenuePassword = verifyVenuePassword;
exports.getVenues = getVenues;
exports.updateVenueGallery = updateVenueGallery;
exports.saveVenue = saveVenue;
exports.deleteVenue = deleteVenue;
const geofence = __importStar(require("./geofence"));
const counterSession = __importStar(require("./counterSession"));
const activityHistory = __importStar(require("./activityHistory"));
const errors_1 = require("./errors");
// VERIFY VENUE PASSWORD — counter door-login (caller is already a logged-in staff
// member, enforced by the getCallerStaff gate above). Returns only id + name;
// never echoes the password back to the client.
async function verifyVenuePassword(ctx) {
    const { db, event } = ctx;
    return counterSession.result('EVENT_UNASSIGNED', 'Use your assigned event');
    try {
        const { password } = event;
        const code = (password || '').trim();
        if (!code)
            return { success: false, message: 'Invalid password' };
        const res = await db.collection('venues').where({ password: code }).limit(1).get();
        if (!res.data || res.data.length === 0) {
            return { success: false, message: 'Invalid password' };
        }
        const venue = res.data[0];
        return { success: true, venue: { _id: venue._id, name: venue.name } };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// GET VENUES — admin venue management (venue-list / venue-edit / event-edit).
// Admin-only (not in COUNTER_ALLOWED_ACTIONS). Includes the password field because
// the admin UI displays and edits it. Replaces direct client reads of the collection
// so it can be locked down to no-client-access.
async function getVenues(ctx) {
    const { db, event } = ctx;
    const { id } = event;
    try {
        if (id) {
            const res = await db.collection('venues').doc(id).get();
            return { success: true, data: res.data ? [res.data] : [] };
        }
        // Same unbounded-.get() cap as getPromoters — the venue list must not truncate.
        const res = await db.collection('venues').limit(1000).get();
        return { success: true, data: res.data || [] };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// VENUE GALLERY — admin edits photos of a venue from its card. `add` /
// `remove` carry cloud:// fileIDs; removed files are also deleted from
// storage so the gallery never leaves orphaned junk behind. This is the
// data source of the guest app's Gallery tiles (getVenueGalleries in
// clientAuth).
async function updateVenueGallery(ctx) {
    const { cloud, db, event } = ctx;
    try {
        const { id, add, remove } = event;
        if (!id)
            return { success: false, message: 'No venue id' };
        const addList = Array.isArray(add) ? add.filter(Boolean) : [];
        const removeList = Array.isArray(remove) ? remove.filter(Boolean) : [];
        const docRes = await db.collection('venues').doc(id).get();
        const current = Array.isArray(docRes.data && docRes.data.galleryImages) ? docRes.data.galleryImages : [];
        let next = current.filter(f => removeList.indexOf(f) === -1);
        addList.forEach(f => { if (next.indexOf(f) === -1)
            next.push(f); });
        await db.collection('venues').doc(id).update({
            data: { galleryImages: next, updatedAt: db.serverDate() }
        });
        if (removeList.length > 0) {
            await cloud.deleteFile({ fileList: removeList }).catch(() => { });
        }
        return { success: true, galleryImages: next };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// SAVE VENUE (create or update)
async function saveVenue(ctx) {
    const { db, caller, event } = ctx;
    const { id, eventId } = event;
    try {
        const { name, password, address, latitude, longitude } = event;
        if (!name || !password)
            return { success: false, message: 'Name and password required' };
        const lat = Number(latitude || 0);
        const lng = Number(longitude || 0);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180)
            return { success: false, message: 'Invalid venue coordinates' };
        const fence = event.geofence === undefined ? null : geofence.sanitizeConfig(event.geofence, { latitude: lat, longitude: lng });
        if (fence && !fence.ok)
            return { success: false, message: fence.message };
        const venueData = {
            name: name.trim(),
            password: password.trim(),
            address: address || '',
            latitude: lat,
            longitude: lng,
            ...(fence ? { geofence: fence.config } : {}),
            updatedAt: db.serverDate()
        };
        if (id) {
            const existingRes = await db.collection('venues').doc(id).get();
            const existing = existingRes.data;
            if (!existing)
                return { success: false, message: 'Venue not found' };
            if (existing.password !== venueData.password) {
                const auditId = require('crypto').randomBytes(16).toString('hex');
                await db.runTransaction(async (tx) => {
                    const live = (await tx.collection('venues').doc(id).get()).data;
                    if (!live || live.password !== existing.password || live.passwordVersion !== existing.passwordVersion)
                        throw new Error('Venue changed; refresh');
                    await tx.collection('venues').doc(id).update({ data: {
                            ...venueData, passwordVersion: (live.passwordVersion || 0) + 1,
                            revokedCounterSessionHash: live.counterSession && live.counterSession.idHash || '',
                            counterSession: db.command.remove()
                        } });
                    await tx.collection('counter_session_history').doc(auditId).set({ data: counterSession.auditData(db, 'VENUE_PASSWORD_CHANGED', live, null, { adminId: caller._id, adminName: caller.name,
                            eventId: live.counterSession && live.counterSession.eventId,
                            eventTitle: live.counterSession && live.counterSession.eventTitle,
                            sessionId: live.counterSession && live.counterSession.idHash,
                            reason: 'password_changed', result: 'success' }) });
                });
            }
            else {
                await db.collection('venues').doc(id).update({ data: venueData });
            }
            return { success: true, id };
        }
        else {
            const res = await db.collection('venues').add({ data: { ...venueData, createdAt: db.serverDate() } });
            return { success: true, id: res._id };
        }
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
// DELETE VENUE
async function deleteVenue(ctx) {
    const { db, caller, event } = ctx;
    const { id } = event;
    try {
        if (!id)
            return { success: false, message: 'No ID provided' };
        const auditId = activityHistory.id();
        await db.runTransaction(async (tx) => {
            const venue = (await tx.collection('venues').doc(id).get()).data;
            if (!venue)
                return;
            await tx.collection('venues').doc(id).remove();
            await activityHistory.append(tx, db, 'VENUE_DELETED', caller, venue, null, { _id: id, name: venue.name }, {}, auditId);
        });
        return { success: true };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
