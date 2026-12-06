"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SHANGHAI_OFFSET_MIN = void 0;
exports.eventRange = eventRange;
exports.eventEndMs = eventEndMs;
exports.eventHasEnded = eventHasEnded;
exports.rangesOverlap = rangesOverlap;
exports.businessDate = businessDate;
exports.shanghaiLabel = shanghaiLabel;
// Unified event clock for 2Night. Events are stored as Shanghai wall-clock
// fields (date YYYY-MM-DD, startTime/endTime HH:mm). The business day runs
// 06:00→06:00; an event whose end time is before noon belongs to the previous
// calendar date and crosses midnight.
exports.SHANGHAI_OFFSET_MIN = 480;
const DAY_MS = 86400000;
const BUSINESS_RESET_HOUR = 6;
const pad = (n) => String(n).padStart(2, '0');
function shanghaiParts(ms) {
    const local = new Date(ms + exports.SHANGHAI_OFFSET_MIN * 60000);
    return { date: local.getUTCFullYear() + '-' + pad(local.getUTCMonth() + 1) + '-' + pad(local.getUTCDate()),
        minutes: local.getUTCHours() * 60 + local.getUTCMinutes() };
}
function midnight(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || ''))
        return null;
    const ms = Date.parse(date + 'T00:00:00+08:00');
    return Number.isFinite(ms) ? ms : null;
}
function minuteOfDay(value) {
    if (!/^\d{2}:\d{2}$/.test(value || ''))
        return null;
    const [h, m] = value.split(':').map(Number);
    return h > 23 || m > 59 ? null : h * 60 + m;
}
/** [start, end) instant range of an event, or null for malformed/absent fields. */
function eventRange(ev) {
    const base = midnight(ev.date || '');
    const endMinutes = minuteOfDay(ev.endTime);
    if (base === null || endMinutes === null)
        return null;
    const startMinutes = minuteOfDay(ev.startTime);
    let end = base + endMinutes * 60000;
    if (endMinutes < 12 * 60)
        end += DAY_MS; // after-midnight close
    // Without a usable startTime the shift is measured from midnight; the
    // rollover guard only applies when both bounds are known.
    const start = startMinutes === null ? base : base + startMinutes * 60000;
    if (startMinutes !== null && end <= start)
        end += DAY_MS;
    return { start, end };
}
function eventEndMs(ev) {
    const range = eventRange({ date: ev.date, endTime: ev.endTime });
    return range ? range.end : 0;
}
function eventHasEnded(ev, time = Date.now()) {
    if (!ev || ev.isClosed || ev.deleting || ev.status === 'cancelled')
        return true;
    const range = eventRange(ev);
    return !range || time >= range.end;
}
function rangesOverlap(a, b) {
    return a.start < b.end && b.start < a.end;
}
/** Shanghai business date: instant → YYYY-MM-DD with a 06:00 day boundary. */
function businessDate(ms = Date.now()) {
    return shanghaiParts(ms - BUSINESS_RESET_HOUR * 3600000).date;
}
/** Shanghai wall-clock timestamp label, e.g. 2026-12-05 23:30. */
function shanghaiLabel(ms) {
    const p = shanghaiParts(ms);
    return p.date + ' ' + pad(Math.floor(p.minutes / 60)) + ':' + pad(p.minutes % 60);
}
