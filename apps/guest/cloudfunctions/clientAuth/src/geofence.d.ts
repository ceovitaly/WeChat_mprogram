// Types for the hand-written ../geofence.js (byte-identical in every cloud
// function that gates a check-in; see README.md). Declaration only.
import type { DbDocument } from './types/server';

export interface GeofenceConfig {
  latitude: number;
  longitude: number;
  radiusMeters: number;
  maxAccuracyMeters: number;
  maxFixAgeMs: number;
}

export type GeofenceResult =
  | { ok: true; code: 'GEOFENCE_OFF' }
  | {
      ok: true;
      code: 'INSIDE' | 'WITHIN_ACCURACY';
      distance: number;
      accuracy: number;
      radiusMeters: number;
    }
  | {
      ok: false;
      code: 'GEOFENCE_OUTSIDE' | 'GEOFENCE_UNAVAILABLE';
      reason: string;
      message: string;
      distance?: number;
      accuracy?: number;
      radiusMeters?: number;
      ageMs?: number;
      maxAccuracyMeters?: number;
      maxFixAgeMs?: number;
    };

export type SanitizedConfig = { enabled: boolean; radiusMeters: number; maxAccuracyMeters: number; maxFixAgeMs: number };

export const COORDINATE_SYSTEM: string;
export const DEFAULT_RADIUS_METERS: number;
export const MIN_RADIUS_METERS: number;
export const MAX_RADIUS_METERS: number;
export const DEFAULT_MAX_ACCURACY_METERS: number;
export const DEFAULT_MAX_FIX_AGE_MS: number;
export function isEnabled(venue: DbDocument | null | undefined): boolean;
export function readConfig(venue: DbDocument | null): GeofenceConfig | null;
export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number;
export function evaluateFix(config: GeofenceConfig, location: unknown, now: number): GeofenceResult;
export function verify(venue: DbDocument | null | undefined, location: unknown, now?: number): GeofenceResult;
export function sanitizeConfig(
  input: unknown,
  venueCoords: { latitude: unknown; longitude: unknown } | undefined
): { ok: true; config: SanitizedConfig } | { ok: false; message: string };
export function publicConfig(
  venue: DbDocument | null
): { radiusMeters: number; latitude: number; longitude: number } | null;
export function isValidCenter(lat: unknown, lng: unknown): boolean;
