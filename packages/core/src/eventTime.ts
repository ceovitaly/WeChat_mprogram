// Unified event clock for 2Night. Events are stored as Shanghai wall-clock
// fields (date YYYY-MM-DD, startTime/endTime HH:mm). The business day runs
// 06:00→06:00; an event whose end time is before noon belongs to the previous
// calendar date and crosses midnight.
export const SHANGHAI_OFFSET_MIN = 480;
const DAY_MS = 86400000;
const BUSINESS_RESET_HOUR = 6;

const pad = (n: number) => String(n).padStart(2, '0');

function shanghaiParts(ms: number) {
  const local = new Date(ms + SHANGHAI_OFFSET_MIN * 60000);
  return { date: local.getUTCFullYear() + '-' + pad(local.getUTCMonth() + 1) + '-' + pad(local.getUTCDate()),
    minutes: local.getUTCHours() * 60 + local.getUTCMinutes() };
}

function midnight(date: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null;
  const ms = Date.parse(date + 'T00:00:00+08:00');
  return Number.isFinite(ms) ? ms : null;
}

function minuteOfDay(value: string | undefined): number | null {
  if (!/^\d{2}:\d{2}$/.test(value || '')) return null;
  const [h, m] = value!.split(':').map(Number);
  return h > 23 || m > 59 ? null : h * 60 + m;
}

/** [start, end) instant range of an event, or null for malformed/absent fields. */
export function eventRange(ev: { date?: string; startTime?: string; endTime?: string }): { start: number; end: number } | null {
  const base = midnight(ev.date || '');
  const endMinutes = minuteOfDay(ev.endTime);
  if (base === null || endMinutes === null) return null;
  const startMinutes = minuteOfDay(ev.startTime);
  let end = base + endMinutes * 60000;
  if (endMinutes < 12 * 60) end += DAY_MS; // after-midnight close
  // Without a usable startTime the shift is measured from midnight; the
  // rollover guard only applies when both bounds are known.
  const start = startMinutes === null ? base : base + startMinutes * 60000;
  if (startMinutes !== null && end <= start) end += DAY_MS;
  return { start, end };
}

export function eventEndMs(ev: { date?: string; endTime?: string }): number {
  const range = eventRange({ date: ev.date, endTime: ev.endTime });
  return range ? range.end : 0;
}

export function eventHasEnded(ev: { date?: string; endTime?: string; isClosed?: boolean; deleting?: boolean; status?: string },
  time = Date.now()): boolean {
  if (!ev || ev.isClosed || ev.deleting || ev.status === 'cancelled') return true;
  const range = eventRange(ev);
  return !range || time >= range.end;
}

export function rangesOverlap(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

/** Shanghai business date: instant → YYYY-MM-DD with a 06:00 day boundary. */
export function businessDate(ms = Date.now()): string {
  return shanghaiParts(ms - BUSINESS_RESET_HOUR * 3600000).date;
}

/** Shanghai wall-clock timestamp label, e.g. 2026-12-05 23:30. */
export function shanghaiLabel(ms: number): string {
  const p = shanghaiParts(ms);
  return p.date + ' ' + pad(Math.floor(p.minutes / 60)) + ':' + pad(p.minutes % 60);
}
