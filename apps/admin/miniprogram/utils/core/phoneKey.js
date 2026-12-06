"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.phoneKey = phoneKey;
exports.legacyPhoneVariants = legacyPhoneVariants;
// International-safe phone identity. Never collapse to "last N digits":
// different countries share suffixes, so truncation merges foreign numbers.
// phoneKey is the indexed equality key stored on guests (`+<country><number>`
// when the country is known); legacyPhoneVariants lists the exact strings a
// pre-phoneKey row may hold, so old data stays matchable without scans.
const CN_MOBILE = /^1[3-9]\d{9}$/;
function phoneKey(input) {
    const raw = String(input || '').trim();
    const digits = raw.replace(/\D/g, '');
    if (!digits)
        return '';
    if (raw.startsWith('+'))
        return '+' + digits;
    // Bare 11-digit CN mobile without prefix → national default +86.
    if (CN_MOBILE.test(digits))
        return '+86' + digits;
    return digits; // unknown format: keep the full digit string
}
function legacyPhoneVariants(input) {
    const raw = String(input || '').trim();
    const digits = raw.replace(/\D/g, '');
    const out = new Set();
    if (raw)
        out.add(raw);
    if (digits)
        out.add(digits);
    if (!digits)
        return [];
    if (raw.startsWith('+')) {
        out.add('+' + digits);
        if (digits.startsWith('86') && CN_MOBILE.test(digits.slice(2)))
            out.add(digits.slice(2)); // CN only
    }
    else if (CN_MOBILE.test(digits)) {
        out.add('+86' + digits);
    }
    return [...out];
}
