"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.diagnostic = diagnostic;
const MESSAGES = {
    AUTH_REQUIRED: 'Authentication required',
    FORBIDDEN: 'Permission denied',
    EVENT_UNASSIGNED: 'Event not assigned',
    REGISTRATION_UNAVAILABLE: 'Registration unavailable',
    HISTORY_UNAVAILABLE: 'History unavailable',
    INTERNAL_ERROR: 'Operation unavailable'
};
function diagnostic(code, requestId) {
    const id = typeof requestId === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(requestId)
        ? requestId : undefined;
    return id ? { success: false, code, message: MESSAGES[code], requestId: id }
        : { success: false, code, message: MESSAGES[code] };
}
