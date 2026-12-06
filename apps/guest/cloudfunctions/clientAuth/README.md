# clientAuth (Guest, V5 server package)

Guest-facing authentication, phone binding, tickets/registration, promo codes,
check-in/geofence, events, venues and image resolution. Deployed name:
`clientAuthV5` (the Alpha `clientAuth` function is untouched).

## Layout (Stage 2 — structural refactor)

| Path | Role |
| --- | --- |
| `src/index.ts` | Entry point: identity resolution, dispatch table, error boundary only |
| `src/runtime.ts` | `wx-server-sdk` handle (`cloud`) and default `db` singletons |
| `src/auth.ts` | `getMe` |
| `src/phone.ts`, `src/phoneLookup.ts` | WeChat phone decryption, phone ownership checks |
| `src/tickets.ts` | Availability, free-registration submission/switch, completion |
| `src/promoters.ts` | `verifyPromoCode` |
| `src/checkin.ts` | Check-in token inspection, Confirm Arrival, geofence state/report |
| `src/events.ts` | `getEvents`, `getEventDetail` |
| `src/venues.ts`, `src/media.ts` | Venue/gallery lookup, image URL resolution |
| `src/types/*.d.ts` | Structural types for the untyped `wx-server-sdk` and Node globals |
| `src/*.d.ts` (next to the twins below) | Declarations for the hand-written CommonJS twins |
| `*.js` in this folder | **Generated** CommonJS runtime — the code the cloud function runs |

Function bodies were moved verbatim from the former single-file `index.js`
(baseline `4c2a6bb`, 518 lines → 64-line router); only type annotations and
module wiring were added.

## Hand-written runtime twins (not generated from `src/`)

`checkinTokens.js`, `freeRegistrationPolicy.js`, `switchFreeRegistration.js`,
`guestGeofence.js`, `geofence.js`, `wechatConfig.js` are byte-identical to the
Admin `cloudfunctions/clientAuth` bundle (see `docs/API_CONTRACTS.md`). They stay
CommonJS and are typed for TypeScript through the matching `src/*.d.ts` shims.
`tools/sync-server-shared.mjs` copies these six exact-byte helpers from the
read-only Admin `clientAuth` source; `--check` and offline packaging reject drift.
The deployed Alpha function is never replaced by this V5 package.

## Build

```bash
npm run build:core        # repository root — generates ./core (Shared Core)
node build.mjs            # compile src/*.ts → ./*.js in this folder
node build.mjs --check    # fail if any runtime *.js differs from src/*.ts
```

`src/core/` is generated (git-ignored) from `./core/*.d.ts` so the
`./core/eventTime` imports type-check at their runtime-relative paths. Never
hand-edit `src/core/` or the generated `*.js`.
