"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.dateFieldToMs = void 0;
// Extracted verbatim from manageApplicationsV5/index.js (Stage 2 split).
// Date-field normalisation shared by event counts and report ordering.
const dateFieldToMs = (v) => {
    if (!v)
        return 0;
    const raw = (typeof v === 'object' && v.$date !== undefined) ? v.$date : v;
    const t = new Date(raw).getTime();
    return isNaN(t) ? 0 : t;
};
exports.dateFieldToMs = dateFieldToMs;
