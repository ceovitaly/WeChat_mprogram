"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getTeamCounts = getTeamCounts;
const errors_1 = require("./errors");
async function getTeamCounts(ctx) {
    const { db, event } = ctx;
    const { status } = event;
    try {
        const [venues, staff, promoters, pending, guests] = await Promise.all([
            db.collection('venues').count(),
            db.collection('staff').where({ role: 'counter' }).count(),
            db.collection('promoters').count(),
            db.collection('promoters').where({ status: 'pending' }).count(),
            // registrations are one row per guest PER EVENT; guests are distinct people
            db.collection('guests').count()
        ]);
        return {
            success: true,
            venueCount: venues.total,
            staffCount: staff.total,
            promoterCount: promoters.total,
            pendingCount: pending.total,
            totalGuests: guests.total
        };
    }
    catch (e) {
        return (0, errors_1.safeError)(e);
    }
}
