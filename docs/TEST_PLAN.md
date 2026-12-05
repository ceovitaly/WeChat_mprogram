# Test plan — prepared, not executed

The owner forbids running tests, builds, Preview and emulator at this stage. Existing tests under `apps/{admin,guest}/tests` refer to their old sibling layout; repair these paths before running anything. Source-regex tests alone do not prove behavior.

| Layer | Required scenarios |
|---|---|
| Pure policy/unit | Shanghai overnight dates, explicit endDate, missing times, same-day free replacement, 3-hour retention, paid/unknown-order protection, QR expiry and signature, geofence accuracy margin, invitation TTL/one-time use |
| API contract | Every `FEATURE_REGISTRY.md` action: role denial, identity source, malformed inputs, unknown result code fail-closed, legacy published-client response, idempotent retry |
| Transaction/integration | Simultaneous guest check-in, two free registrations, invitation redemption, assignment overlap, Counter-session take-over/logout, late audit during archive, upload verification failure, bounded cursor pagination |
| Guest UI | Feed/gallery/detail/search, quick login, promoter, free+paid Wallet, privacy consent, GPS unavailable/outside, 15-minute foreground-only behavior, linked legal pages |
| Admin UI | Event editing/venue cascade, assignment, Counter arrival/restore, QR, NO SCAN, guest lists, all three Past Events reports, diagnostics |
| Platform/device | QR scanner, cross-AppID OpenAPI/phone, WeChat Pay gateway (no test transaction without approval), location service, WebView, dark/light, Skyline fallback and legacy renderer, Cloud Storage privacy |
| Release | Backward compatibility with published Alpha, staged rollback and database preservation |

Prepared contract-only commands for a later approved run: `npm install --ignore-scripts` (after dependency/license review), `npm run build:contracts`, `npm run test:contracts`. Neither installation, build nor tests have been run. Other API/UI suites need path fixes and a deliberately isolated CloudBase test environment. Do not mark a scenario passed from static inspection.
