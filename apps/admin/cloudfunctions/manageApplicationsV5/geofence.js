'use strict';
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_MAX_FIX_AGE_MS = exports.DEFAULT_MAX_ACCURACY_METERS = exports.MAX_RADIUS_METERS = exports.MIN_RADIUS_METERS = exports.DEFAULT_RADIUS_METERS = exports.COORDINATE_SYSTEM = void 0;
exports.isEnabled = isEnabled;
exports.readConfig = readConfig;
exports.haversineMeters = haversineMeters;
exports.evaluateFix = evaluateFix;
exports.verify = verify;
exports.sanitizeConfig = sanitizeConfig;
exports.publicConfig = publicConfig;
exports.isValidCenter = isValidCenter;
// ─── Venue check-in geofence — shared, dependency-free validator ───────────
//
// Standalone on purpose (no wx-server-sdk, no DB): the same file is meant to
// be copied into every cloud function that gates a check-in (manageApplications
// for the counter path, checkInGuest, and clientAuth for the guest's own QR
// scan — `confirmArrival`). Keep the copies byte-identical.
//
// Venue document fields consumed (all under the `venues` collection):
//   latitude, longitude   GCJ-02 centre of the fence — the SAME top-level
//                         fields the admin sets with the map picker / manual
//                         input on venue-edit. No separate centre copy: one
//                         source of truth, so the display location and the
//                         gate can never disagree.
//   geofence.enabled          boolean — absent/false = geofence OFF = every
//                             check-in passes (backward compatibility for
//                             every venue created before this feature).
//   geofence.radiusMeters     integer 20..2000, default 150.
//   geofence.maxAccuracyMeters  optional, 10..1000, default 100. A fix whose
//                               `accuracy` (radius of uncertainty, metres) is
//                               worse than this is UNAVAILABLE, not "outside".
//   geofence.maxFixAgeMs      optional, 10s..10min, default 120000. A fix
//                               older than this (by the server clock) is
//                               UNAVAILABLE.
//
// Location (client fix) shape — the ONLY accepted shape:
//   { coordinateSystem: 'gcj02', sampledAt: <ms epoch, client clock>,
//     latitude: <number>, longitude: <number>, accuracy: <metres, number> }
// Both the venue centre and the fix must be GCJ-02 (what wx.getLocation /
// wx.chooseLocation return for type 'gcj02'). Mixing a WGS-84 fix into a
// GCJ-02 fence shifts the result by 100–700 m, which is why the coordinate
// system is declared explicitly and anything else is refused.
//
// verify(venue, location, now = Date.now()) →
//   { ok: true,  code: 'GEOFENCE_OFF' }                      fence disabled / no venue
//   { ok: true,  code: 'INSIDE' | 'WITHIN_ACCURACY', distance, accuracy, radiusMeters }
//   { ok: false, code: 'GEOFENCE_OUTSIDE',    reason, message, distance, accuracy, radiusMeters }
//   { ok: false, code: 'GEOFENCE_UNAVAILABLE', reason, message }
//
// Callers must branch on `ok` first. `code` on success is informational.
// `reason` on failure is a stable sub-code for logs; `message` is guest-facing
// English copy (the client renders its own copy keyed by `code`).
//
// Decision rule (the "radius margin"):
//   confirmed OUTSIDE  ⇔ distance − accuracy > radius
//   INSIDE             ⇔ distance + accuracy ≤ radius
//   WITHIN_ACCURACY    ⇔ otherwise — the uncertainty circle straddles the
//                        fence; NOT confirmed outside, so the guest is let
//                        through. A 150 m fence already tolerates a door-side
//   fix; refusing the straddling band would turn every poor-accuracy fix at
//   the entrance into a false refusal. Tighten `radiusMeters` /
//   `maxAccuracyMeters` on the venue instead of changing this rule.
const COORDINATE_SYSTEM = 'gcj02';
exports.COORDINATE_SYSTEM = COORDINATE_SYSTEM;
const EARTH_RADIUS_METERS = 6371000;
const DEFAULT_RADIUS_METERS = 150;
exports.DEFAULT_RADIUS_METERS = DEFAULT_RADIUS_METERS;
const MIN_RADIUS_METERS = 20;
exports.MIN_RADIUS_METERS = MIN_RADIUS_METERS;
const MAX_RADIUS_METERS = 2000;
exports.MAX_RADIUS_METERS = MAX_RADIUS_METERS;
const DEFAULT_MAX_ACCURACY_METERS = 100;
exports.DEFAULT_MAX_ACCURACY_METERS = DEFAULT_MAX_ACCURACY_METERS;
const MIN_MAX_ACCURACY_METERS = 10;
const MAX_MAX_ACCURACY_METERS = 1000;
const DEFAULT_MAX_FIX_AGE_MS = 2 * 60 * 1000;
exports.DEFAULT_MAX_FIX_AGE_MS = DEFAULT_MAX_FIX_AGE_MS;
const MIN_MAX_FIX_AGE_MS = 10 * 1000;
const MAX_MAX_FIX_AGE_MS = 10 * 60 * 1000;
// A fix stamped "in the future" by more than this is a clock problem, not a
// fix; inside the window we treat it as fresh (phones drift by minutes).
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const OUTSIDE = 'GEOFENCE_OUTSIDE';
const UNAVAILABLE = 'GEOFENCE_UNAVAILABLE';
const OFF = 'GEOFENCE_OFF';
const INSIDE = 'INSIDE';
const WITHIN_ACCURACY = 'WITHIN_ACCURACY';
const COPY = {
    CONFIG_INVALID: 'This venue’s check-in area is misconfigured. Please see the door staff.',
    LOCATION_MISSING: 'We could not confirm your location. Please allow location access and scan again.',
    COORDINATE_SYSTEM: 'We could not confirm your location. Please scan again.',
    COORDINATES_INVALID: 'We could not confirm your location. Please scan again.',
    ACCURACY_INVALID: 'We could not confirm your location. Please step outside for a clearer signal and scan again.',
    ACCURACY_TOO_LOW: 'Your location is not precise enough yet. Please step outside for a clearer signal and scan again.',
    FIX_TIME_INVALID: 'We could not confirm your location. Please scan again.',
    FIX_STALE: 'Your location reading is out of date. Please scan again.',
    CONFIRMED_OUTSIDE: 'You are not inside the venue’s check-in area. Please move closer to the entrance and scan again.'
};
function isFiniteNumber(value) {
    return typeof value === 'number' && isFinite(value);
}
// Form values (admin UI) arrive as strings; server-side fixes must be numbers.
function toNumber(value) {
    if (typeof value === 'number')
        return isFinite(value) ? value : NaN;
    if (typeof value === 'string' && value.trim() !== '')
        return Number(value);
    return NaN;
}
function isValidLatitude(lat) {
    return isFiniteNumber(lat) && lat >= -90 && lat <= 90;
}
function isValidLongitude(lng) {
    return isFiniteNumber(lng) && lng >= -180 && lng <= 180;
}
// (0, 0) is the "unset" sentinel the admin UI writes; it is in the Gulf of
// Guinea and never a real venue.
function isValidCenter(lat, lng) {
    return isValidLatitude(lat) && isValidLongitude(lng) && !(lat === 0 && lng === 0);
}
function isEnabled(venue) {
    return !!(venue && venue.geofence && venue.geofence.enabled === true);
}
function clampInt(value, min, max, fallback) {
    if (!isFiniteNumber(value))
        return fallback;
    const n = Math.round(value);
    return Math.min(max, Math.max(min, n));
}
// Reads and normalises the persisted config. Returns null when the config is
// unusable (fence ON but the venue has no valid centre, or a stored numeric
// field is not a number at all). Missing optional fields take defaults.
function readConfig(venue) {
    if (!venue || typeof venue !== 'object')
        return null;
    const g = venue.geofence;
    if (!g || typeof g !== 'object')
        return null;
    if (!isValidCenter(venue.latitude, venue.longitude))
        return null;
    const pick = (value, min, max, fallback) => {
        if (value === undefined || value === null)
            return fallback;
        if (!isFiniteNumber(value))
            return NaN;
        return clampInt(value, min, max, NaN);
    };
    const radiusMeters = pick(g.radiusMeters, MIN_RADIUS_METERS, MAX_RADIUS_METERS, DEFAULT_RADIUS_METERS);
    const maxAccuracyMeters = pick(g.maxAccuracyMeters, MIN_MAX_ACCURACY_METERS, MAX_MAX_ACCURACY_METERS, DEFAULT_MAX_ACCURACY_METERS);
    const maxFixAgeMs = pick(g.maxFixAgeMs, MIN_MAX_FIX_AGE_MS, MAX_MAX_FIX_AGE_MS, DEFAULT_MAX_FIX_AGE_MS);
    if (!isFiniteNumber(radiusMeters) || !isFiniteNumber(maxAccuracyMeters) || !isFiniteNumber(maxFixAgeMs))
        return null;
    return {
        latitude: venue.latitude,
        longitude: venue.longitude,
        radiusMeters,
        maxAccuracyMeters,
        maxFixAgeMs
    };
}
// Great-circle distance in metres. Fine for fence-scale distances; GCJ-02's
// offset from WGS-84 is consistent across a city, so GCJ-02→GCJ-02 distances
// are accurate to a few metres.
function haversineMeters(lat1, lng1, lat2, lng2) {
    const toRad = d => d * Math.PI / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(a)));
}
function unavailable(reason, extra) {
    const out = { ok: false, code: UNAVAILABLE, reason, message: COPY[reason] || COPY.LOCATION_MISSING };
    if (extra)
        Object.keys(extra).forEach(k => { out[k] = extra[k]; });
    return out;
}
// Validates a client fix against the normalised config. Pure; exported for
// the client-side classifier mirror and for tests outside this file.
function evaluateFix(config, location, now) {
    if (!location || typeof location !== 'object')
        return unavailable('LOCATION_MISSING');
    if (location.coordinateSystem !== COORDINATE_SYSTEM)
        return unavailable('COORDINATE_SYSTEM');
    const { latitude, longitude, accuracy, sampledAt } = location;
    if (!isValidCenter(latitude, longitude))
        return unavailable('COORDINATES_INVALID');
    if (!isFiniteNumber(accuracy) || accuracy < 0)
        return unavailable('ACCURACY_INVALID');
    if (accuracy > config.maxAccuracyMeters)
        return unavailable('ACCURACY_TOO_LOW', { accuracy, maxAccuracyMeters: config.maxAccuracyMeters });
    if (!isFiniteNumber(sampledAt))
        return unavailable('FIX_TIME_INVALID');
    const age = now - sampledAt;
    if (age < -MAX_FUTURE_SKEW_MS)
        return unavailable('FIX_TIME_INVALID');
    if (age > config.maxFixAgeMs)
        return unavailable('FIX_STALE', { ageMs: age, maxFixAgeMs: config.maxFixAgeMs });
    const distance = Math.round(haversineMeters(config.latitude, config.longitude, latitude, longitude));
    const shared = { distance, accuracy, radiusMeters: config.radiusMeters };
    if (distance - accuracy > config.radiusMeters) {
        return Object.assign({ ok: false, code: OUTSIDE, reason: 'CONFIRMED_OUTSIDE', message: COPY.CONFIRMED_OUTSIDE }, shared);
    }
    return Object.assign({ ok: true, code: distance + accuracy <= config.radiusMeters ? INSIDE : WITHIN_ACCURACY }, shared);
}
function verify(venue, location, now = Date.now()) {
    if (!isEnabled(venue))
        return { ok: true, code: OFF };
    const config = readConfig(venue);
    if (!config)
        return unavailable('CONFIG_INVALID');
    return evaluateFix(config, location, now);
}
// Admin-side validation for `saveVenue`. `input` is whatever the venue-edit
// form posted ({ enabled, radiusMeters, maxAccuracyMeters?, maxFixAgeMs? };
// numbers or numeric strings), `venueCoords` is the { latitude, longitude }
// about to be stored on the same venue doc. Returns
//   { ok: true, config }  — the object to store as `venues.geofence`
//   { ok: false, message } — refuse the save, show `message` to the admin
// Optional fields are always persisted (normalised) so re-enabling later keeps
// the tuned values; the UI only edits `enabled` and `radiusMeters`.
function sanitizeConfig(input, venueCoords) {
    const g = input && typeof input === 'object' ? input : {};
    const enabled = g.enabled === true || g.enabled === 'true';
    const radiusRaw = toNumber(g.radiusMeters);
    const radiusMeters = g.radiusMeters === undefined ? DEFAULT_RADIUS_METERS : radiusRaw;
    if (!isFiniteNumber(radiusMeters) || radiusMeters < MIN_RADIUS_METERS || radiusMeters > MAX_RADIUS_METERS) {
        return { ok: false, message: 'Check-in radius must be between ' + MIN_RADIUS_METERS + ' and ' + MAX_RADIUS_METERS + ' m' };
    }
    const accRaw = g.maxAccuracyMeters === undefined || g.maxAccuracyMeters === null || g.maxAccuracyMeters === '' ? DEFAULT_MAX_ACCURACY_METERS : toNumber(g.maxAccuracyMeters);
    const maxAccuracyMeters = accRaw;
    if (!isFiniteNumber(maxAccuracyMeters) || maxAccuracyMeters < MIN_MAX_ACCURACY_METERS || maxAccuracyMeters > MAX_MAX_ACCURACY_METERS) {
        return { ok: false, message: 'Location accuracy limit must be between ' + MIN_MAX_ACCURACY_METERS + ' and ' + MAX_MAX_ACCURACY_METERS + ' m' };
    }
    const ageRaw = g.maxFixAgeMs === undefined || g.maxFixAgeMs === null || g.maxFixAgeMs === '' ? DEFAULT_MAX_FIX_AGE_MS : toNumber(g.maxFixAgeMs);
    const maxFixAgeMs = ageRaw;
    if (!isFiniteNumber(maxFixAgeMs) || maxFixAgeMs < MIN_MAX_FIX_AGE_MS || maxFixAgeMs > MAX_MAX_FIX_AGE_MS) {
        return { ok: false, message: 'Fix age limit must be between ' + (MIN_MAX_FIX_AGE_MS / 1000) + ' s and ' + (MAX_MAX_FIX_AGE_MS / 60000) + ' min' };
    }
    if (enabled) {
        const c = venueCoords || {};
        if (!isValidCenter(toNumber(c.latitude), toNumber(c.longitude))) {
            return { ok: false, message: 'Set valid venue coordinates before enabling the check-in geofence' };
        }
    }
    return { ok: true, config: { enabled, radiusMeters, maxAccuracyMeters, maxFixAgeMs } };
}
// Public-safe projection for the guest app (getGuestGeofenceState): the fence
// centre/radius are needed client-side to classify transitions, and they are
// not secrets (the venue address is already public via getVenue). Exposes
// nothing else from the venue doc.
function publicConfig(venue) {
    const config = readConfig(venue);
    if (!config || !isEnabled(venue))
        return null;
    return { radiusMeters: config.radiusMeters, latitude: config.latitude, longitude: config.longitude };
}
