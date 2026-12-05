# Architecture — Beta 5.0 (working)

## Source and deploy boundary
`apps/admin` and `apps/guest` remain separately openable native WeChat Mini Programs with their original project configuration and AppIDs. They are Alpha snapshots at `2672c4f` and `cd70932`; this monorepo is a *local source branch*, not a deployed or operational Beta release. Both AppIDs point at a shared CloudBase environment; a local build does not isolate production. Do not deploy from this branch without a separately approved isolated environment and migration gate.

## Current runtime (not yet modularized)
- Admin: 11 root pages + 10 `packageAdmin` pages, custom role-aware tab bar, `loginStaff`, `manageStaff`, `manageApplications`, `checkInGuest`, `clientAuth`, `payments` cloud functions. `manageApplications` dispatches 46 actions; some history, archive, counter and geofence helpers are already split.
- Guest: 8 pages; its `clientAuth` source is duplicated in Admin, `login` is Guest-only; `payments` is served from Admin's cloud package. Calls use the cross-account `app.getCloud()` instance. Guest profile and some event/registration reads are direct database calls (permission rules must be verified before claims of server-only enforcement).
- Shared collections: `staff`, `venues`, `events`, `promoters`, `guests`, `registrations`, `orders`, `reports`, `counter_session_history`. Legacy `promo_codes` is excluded. Store `venueId` AND denormalized `venueName`; promoter renames cascade.

## Target boundaries, without changing production contracts prematurely
`packages/contracts` defines typed action envelopes and domain states; `packages/core` holds pure time, registration and geofence rules; server-only packages hold crypto, credentials and database transactions. A preparation script may distribute shared server code into both function packages, but no client bundle may contain server secrets or raw CloudBase admin SDK. Keep payment behavior isolated. Split the 46-action dispatcher by domain while preserving action names/response shapes until versioned clients exist. Count cloud calls, bytes and package size against `BASELINE_METRICS.md` before introducing dependencies.

## Decision gates
Skyline/glass-easel, TDesign and any third-party source require compatibility and license evidence before adoption. Keep a WebView rendering fallback until QR, pay, location, OpenAPI and webview work on devices. No final UI/design rollout until the owner approves prototypes. History purge and registration deletion are OFF until a complete verified archive and safe published-client transition.
