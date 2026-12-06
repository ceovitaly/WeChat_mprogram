"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.canWorkEvent = canWorkEvent;
/** An admin's global scope never implicitly becomes a Counter assignment. */
function canWorkEvent(staff, eventId, assignments) {
    if (!staff.active)
        return { allowed: false, code: 'STAFF_INACTIVE' };
    if (!staff.staffId || !eventId)
        return { allowed: false, code: 'ASSIGNMENT_INVALID' };
    if (staff.role !== 'counter' && staff.role !== 'promoter')
        return { allowed: false, code: 'EVENT_UNASSIGNED' };
    return assignments.some(a => a.staffId === staff.staffId && a.eventId === eventId && a.status === 'active')
        ? { allowed: true }
        : { allowed: false, code: 'EVENT_UNASSIGNED' };
}
