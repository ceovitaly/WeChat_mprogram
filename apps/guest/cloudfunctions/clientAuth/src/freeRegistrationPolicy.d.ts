// Types for the hand-written ../freeRegistrationPolicy.js (byte-identical in
// the Admin and Guest clientAuth bundles; see README.md). Declaration only.
import type { DbDocument } from './types/server';

export const THREE_HOURS_MS: number;
export function timestampMs(value: unknown): number;
export function isFreeRegistration(reg: DbDocument | null | undefined): boolean;
export function eventEndMs(ev: DbDocument | null | undefined): number;
export function eventHasFinished(ev: DbDocument | null | undefined, now: number): boolean;
export function hasAttendanceMark(reg: DbDocument | null | undefined): boolean;
export function attendanceMs(reg: DbDocument | null | undefined, ev?: unknown): number;
export function retentionReason(
  reg: DbDocument | null | undefined,
  ev: DbDocument | null | undefined,
  now: number
): string;
