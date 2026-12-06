export declare const SHANGHAI_OFFSET_MIN = 480;
/** [start, end) instant range of an event, or null for malformed/absent fields. */
export declare function eventRange(ev: {
    date?: string;
    startTime?: string;
    endTime?: string;
}): {
    start: number;
    end: number;
} | null;
export declare function eventEndMs(ev: {
    date?: string;
    endTime?: string;
}): number;
export declare function eventHasEnded(ev: {
    date?: string;
    endTime?: string;
    isClosed?: boolean;
    deleting?: boolean;
    status?: string;
}, time?: number): boolean;
export declare function rangesOverlap(a: {
    start: number;
    end: number;
}, b: {
    start: number;
    end: number;
}): boolean;
/** Shanghai business date: instant → YYYY-MM-DD with a 06:00 day boundary. */
export declare function businessDate(ms?: number): string;
/** Shanghai wall-clock timestamp label, e.g. 2026-12-05 23:30. */
export declare function shanghaiLabel(ms: number): string;
