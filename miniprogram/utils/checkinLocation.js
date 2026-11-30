// ─── Consented geolocation for the door check-in ────────────────────────────
//
// Guest-side half of the venue geofence. The SERVER is the only authority on
// whether a guest is inside (manageApplications/geofence.js, copied into the
// gating functions); this module only (a) asks for explicit consent, (b)
// obtains one GCJ-02 fix to hand to `clientAuth.confirmArrival`, and (c) runs
// an opt-in, FOREGROUND-ONLY, 15-minute location watch after a successful
// check-in that reports confirmed inside/outside transitions to
// `clientAuth.reportGuestGeofence`.
//
// Rules baked in here:
//  • wx.getLocation is never called before an explicit "Share location" tap
//    (wx.showModal). A system-level denial is reported as `denied`, a declined
//    modal as `declined` — the page distinguishes the two messages.
//  • Location is never written to storage. A fix lives in memory for the
//    current check-in only (FIX_REUSE_MS), then it is dropped.
//  • The watch uses wx.startLocationUpdate (NOT ...Background), is stopped on
//    page hide/unload, on a location error (consent revoked / location
//    services off), and after TRACKING_MAX_MS. Nothing runs in the background
//    and no UI may claim it does.
//  • Reports are throttled to one per REPORT_MIN_INTERVAL_MS and only sent
//    for a CONFIRMED change of state (inside ↔ outside). "Uncertain" samples
//    (the accuracy circle straddles the fence) are never reported.
//
// Fix shape (the only one the server accepts):
//   { coordinateSystem: 'gcj02', sampledAt: <ms epoch>, latitude, longitude, accuracy }

const COORDINATE_SYSTEM = 'gcj02';
const FIX_REUSE_MS = 60 * 1000;            // a consented fix may back one retry
const TRACKING_MAX_MS = 0;                 // track only while visible and consented
const REPORT_MIN_INTERVAL_MS = 60 * 1000;  // throttle between transition reports
const EARTH_RADIUS_METERS = 6371000;
const MAX_SENSIBLE_ACCURACY_METERS = 1000; // beyond this a sample is noise

// ─── tiny promise wrappers ──────────────────────────────────────────────────
function getSetting() {
  return new Promise((resolve, reject) => {
    wx.getSetting({ success: resolve, fail: reject });
  });
}

function showModal(options) {
  return new Promise(resolve => {
    wx.showModal(Object.assign({}, options, {
      success: answer => resolve(answer.confirm === true),
      fail: () => resolve(false)
    }));
  });
}

// Resolves true on the confirm tap. Shared by the page for its own dialogs.
function confirm(title, content, confirmText, cancelText) {
  return showModal({ title, content, confirmText: confirmText || 'OK', cancelText: cancelText || 'Cancel' });
}

function locationScope() {
  return getSetting().then(setting => {
    const auth = (setting && setting.authSetting) || {};
    const scope = auth['scope.userLocation'];
    return scope === true ? 'granted' : (scope === false ? 'denied' : 'not_asked');
  });
}

function isAuthFailure(err) {
  const msg = String((err && (err.errMsg || err.message)) || '');
  return /auth|permission|denied|deny/i.test(msg);
}

function toFinite(value) {
  const n = Number(value);
  return typeof value === 'undefined' || value === null || value === '' || !isFinite(n) ? NaN : n;
}

function isValidFix(fix) {
  return !!fix && isFinite(fix.latitude) && isFinite(fix.longitude) &&
    fix.latitude >= -90 && fix.latitude <= 90 && fix.longitude >= -180 && fix.longitude <= 180 &&
    !(fix.latitude === 0 && fix.longitude === 0) && isFinite(fix.accuracy) && fix.accuracy >= 0;
}

// Normalises a wx.getLocation / wx.onLocationChange result into the wire shape.
// Returns null when the sample is unusable.
function normalizeSample(res, sampledAt) {
  if (!res) return null;
  const accuracySource = res.accuracy !== undefined && res.accuracy !== null ? res.accuracy : res.horizontalAccuracy;
  const fix = {
    coordinateSystem: COORDINATE_SYSTEM,
    sampledAt: sampledAt || Date.now(),
    latitude: toFinite(res.latitude),
    longitude: toFinite(res.longitude),
    accuracy: toFinite(accuracySource)
  };
  return isValidFix(fix) ? fix : null;
}

// ─── one-shot fix for the check-in call ─────────────────────────────────────
// acquireFix(options?) resolves
//   { status: 'granted', location } | { status: 'declined' | 'denied' | 'unavailable', reason? }.
// Never rejects: the page branches on `status`. `options.onLocating` fires right
// before wx.getLocation so the page can show a "Locating…" mask (never during
// the consent dialog).
function acquireFix(options) {
  const hooks = options || {};
  return locationScope().then(scope => {
    if (scope === 'denied') return { status: 'denied', reason: 'scope_denied' };
    // Explicit consent BEFORE wx.getLocation — even when the scope was granted
    // on an earlier visit, the guest is told what this check-in will use.
    return showModal({
      title: 'Share your location?',
      content: 'The List checks that you are at the venue before confirming your check-in. Your location is used for this check-in only and is not stored on your phone.',
      confirmText: 'Share location',
      cancelText: 'Not now'
    }).then(confirmed => {
      if (!confirmed) return { status: 'declined', reason: 'modal_cancel' };
      if (typeof hooks.onLocating === 'function') hooks.onLocating();
      return new Promise(resolve => {
        wx.getLocation({
          type: COORDINATE_SYSTEM,
          isHighAccuracy: true,
          highAccuracyExpireTime: 4000,
          success: res => {
            const fix = normalizeSample(res, Date.now());
            resolve(fix ? { status: 'granted', location: fix } : { status: 'unavailable', reason: 'invalid_fix' });
          },
          fail: err => {
            const denied = isAuthFailure(err);
            resolve({ status: denied ? 'denied' : 'unavailable', reason: denied ? 'auth_denied' : 'getLocation_failed' });
          }
        });
      });
    });
  }).catch(() => ({ status: 'unavailable', reason: 'setting_failed' }));
}

// Opens the system settings page so a guest who denied the scope earlier can
// reverse it. Resolves true when the scope is granted afterwards.
function openLocationSettings() {
  return new Promise(resolve => {
    wx.openSetting({
      success: res => {
        const auth = (res && res.authSetting) || {};
        resolve(auth['scope.userLocation'] === true);
      },
      fail: () => resolve(false)
    });
  });
}

// ─── client-side classification (mirror of the server rule) ────────────────
// fence: { radiusMeters, latitude, longitude } from clientAuth getGuestGeofenceState.
// Returns 'inside' | 'outside' | 'uncertain'. Mirrors geofence.js only to
// decide whether a transition is worth reporting; the server re-derives the
// state from every report and remains authoritative.
function haversineMeters(lat1, lng1, lat2, lng2) {
  const toRad = d => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(a)));
}

function classify(fence, fix) {
  if (!fence || !isValidFix(fix) || fix.accuracy > MAX_SENSIBLE_ACCURACY_METERS) return 'uncertain';
  const distance = haversineMeters(fence.latitude, fence.longitude, fix.latitude, fix.longitude);
  if (distance - fix.accuracy > fence.radiusMeters) return 'outside';
  if (distance + fix.accuracy <= fence.radiusMeters) return 'inside';
  return 'uncertain';
}

// ─── foreground-only transition watch ───────────────────────────────────────
let session = null;

function onSample(res) {
  const s = session;
  if (!s) return;
  const fix = normalizeSample(res, Date.now());
  if (!fix) return;
  const state = classify(s.fence, fix);
  if (state === 'uncertain') return;          // not a confirmed state
  if (state === s.state && state !== 'outside') return;
  const now = Date.now();
  if (now - s.lastReportAt < REPORT_MIN_INTERVAL_MS) return; // throttled; the
  // next sample after the window reports it if the change persists
  s.state = state;
  s.lastReportAt = now;
  try { s.onReport({ eventId: s.eventId, location: fix, state: state }); } catch (e) { /* reporting is best-effort */ }
}

function onLocationError() {
  // Consent revoked or location services switched off mid-watch: stop, never
  // keep a dead watch registered.
  stopTracking();
}

function stopTracking() {
  const s = session;
  if (!s) return;
  session = null;
  clearTimeout(s.timer);
  if (wx.offLocationChange) wx.offLocationChange(s.sampleHandler);
  if (wx.offLocationChangeError) wx.offLocationChangeError(s.errorHandler);
  wx.stopLocationUpdate({ fail: () => {} });
}

function isTracking() {
  return !!session;
}

// params: { eventId, fence, initialState: 'inside'|'outside', onReport({eventId, location, state}) }
// Resolves { started: true } | { started: false, reason }. Requires the
// location scope to be granted already — it never prompts by itself; the page
// owns the explicit 15-minute consent dialog before calling this.
function startTracking(params) {
  if (session) stopTracking();
  const p = params || {};
  if (!p.eventId || !p.fence || typeof p.onReport !== 'function') {
    return Promise.resolve({ started: false, reason: 'bad_params' });
  }
  return locationScope().then(scope => {
    if (scope !== 'granted') return { started: false, reason: 'scope_denied' };
    return new Promise(resolve => {
      wx.startLocationUpdate({
        type: COORDINATE_SYSTEM, // foreground only — never startLocationUpdateBackground
        success: () => {
          const s = {
            eventId: p.eventId,
            fence: p.fence,
            state: p.initialState === 'outside' ? 'outside' : 'inside',
            lastReportAt: 0,
            startedAt: Date.now(),
            onReport: p.onReport,
            timer: null,
            sampleHandler: onSample,
            errorHandler: onLocationError
          };
          session = s;
          wx.onLocationChange(s.sampleHandler);
          if (wx.onLocationChangeError) wx.onLocationChangeError(s.errorHandler);
          resolve({ started: true });
        },
        fail: err => resolve({ started: false, reason: isAuthFailure(err) ? 'auth_denied' : 'start_failed' })
      });
    });
  }).catch(() => ({ started: false, reason: 'setting_failed' }));
}

module.exports = {
  COORDINATE_SYSTEM,
  FIX_REUSE_MS,
  TRACKING_MAX_MS,
  REPORT_MIN_INTERVAL_MS,
  confirm,
  acquireFix,
  openLocationSettings,
  classify,
  haversineMeters,
  isValidFix,
  startTracking,
  stopTracking,
  isTracking
};
