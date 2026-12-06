"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.assigned = assigned;
exports.validateAssignee = validateAssignee;
exports.validateSchedule = validateSchedule;
// Assignment rules packaged with the CloudBase function; IDs come from
// authenticated staff documents and are never taken from a Counter payload.
const { eventRange, rangesOverlap } = require('./core/eventTime');
const { exposed } = require('./errors');
function assigned(staff, event) {
    return !!(staff && staff.role === 'counter' && staff.identityBound === true && staff.lastOpenid &&
        event && event.counterStaffId && event.counterStaffId === staff._id);
}
async function validateAssignee(tx, staffId) {
    if (typeof staffId !== 'string' || !staffId)
        throw exposed('Counter assignment required');
    const staff = (await tx.collection('staff').doc(staffId).get()).data;
    if (!staff || staff.role !== 'counter')
        throw exposed('Counter staff unavailable');
    return staff;
}
const dayStart = date => Date.parse(date + 'T00:00:00+08:00');
const calendarDate = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
async function validateSchedule(tx, db, event, excludeId) {
    const slot = eventRange(event);
    if (!slot)
        throw exposed('Invalid event schedule');
    const base = dayStart(event.date);
    const found = await tx.collection('events').where({ counterStaffId: event.counterStaffId,
        date: db.command.gte(calendarDate(base - 86400000)).lte(calendarDate(base + 86400000)) })
        .limit(100).get();
    if (!found || !Array.isArray(found.data) || found.data.length === 100)
        throw exposed('Cannot verify counter schedule');
    for (const other of found.data) {
        if (other._id === excludeId || other.deleting || other.isClosed || other.status === 'cancelled')
            continue;
        const theirs = eventRange(other);
        if (theirs && rangesOverlap(slot, theirs))
            throw exposed('Counter shift overlaps another event');
    }
    // Concurrent changes to different events for the same employee conflict on
    // this staff document, forcing a fresh schedule read before either commits.
    await tx.collection('staff').doc(event.counterStaffId).update({
        data: { assignmentGuardAt: db.serverDate() }
    });
}
