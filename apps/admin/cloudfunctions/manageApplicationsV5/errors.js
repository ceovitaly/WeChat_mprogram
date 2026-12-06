"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.exposed = exposed;
exports.safeError = safeError;
// Diagnostics boundary for manageApplicationsV5.
// Only errors explicitly marked `exposed` by server code reach the client;
// everything else is logged server-side without payloads and returned as a
// finite code. Raw exception text can embed query fragments or IDs.
function exposed(message) {
    return Object.assign(new Error(message), { exposed: true });
}
function safeError(e, logTag) {
    if (e && e.exposed === true)
        return { success: false, message: e.message };
    console.error('[manageApplicationsV5]', logTag || 'operation failed');
    return { success: false, code: 'OPERATION_FAILED', message: 'Operation could not be completed' };
}
