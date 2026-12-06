# V5 acceptance matrix (source and local checks only)

| Requirement | Actual implementation / files | Verified | Remaining gap |
| --- | --- | --- | --- |
| Independent Guest/Admin builds | `apps/{guest,admin}/project.config.json`, `miniprogram/app.js` | DevTools simulator opens both project roots | Device QR package size and full packaged build not measured |
| Mock/Release isolation | `tools/preview-mode.mjs`, both `miniprogram/app.js`, ignored local guard | Local mode switch and fail-closed guard tests | Physical-device guard/network check pending; mock is never a live backend test |
| Admin explicit Logout | `apps/admin/miniprogram/{app.js,utils/auth.js,pages/register/register.js}` | `apps/admin/tests/admin-logout.test.js`; simulator reaches register without auto-login | Counter session release requires real server; device check pending |
| Guest explicit Logout | `apps/guest/miniprogram/{utils/auth.js,pages/me/me.js}` | Pending Guest-specific device check | Verify no immediate return on physical device |
| Guest Explore/Wallet/Profile | `apps/guest/miniprogram/app.json`, `pages/{feed,mytickets,me,event-detail}` | Main screens opened in mock simulator | Consolidation of club galleries, flows and light theme incomplete |
| Admin Home/Events/Team/Settings | `apps/admin/miniprogram/app.json`, `pages/admin/{main,events,calendar,team}` | Main/Events/Calendar displayed in mock simulator | Requested four-tab IA not implemented; Reports/Ads placeholders |
| Staff identity / assignment / session | `apps/admin/cloudfunctions/{loginStaff,manageApplications}V5/`, `miniprogram/pages/counter/work/` | Local mock regression tests; Counter screen displayed | Shared-cloud Alpha/V5 session race, device and deployment checks pending |
| Domain modules / TypeScript | `packages/core/`, `tools/sync-core.mjs`, V5 function modules | Core local build previously passed | Large `index.js` still owns business routes; full domain split and typed errors incomplete |
| Guest tickets / payment / geofence | `apps/guest/cloudfunctions/clientAuth/`, `apps/guest/miniprogram/pages/{event-detail,mytickets}` | Local mock regression tests | Device/server acceptance and permission tests pending; payment protected, unchanged |
| Archive and XLSX | `apps/admin/cloudfunctions/manageApplicationsV5/{activityArchive,activityXlsx}.js` | Local mock integrity cases | Concurrent snapshot/lock-expiry proof absent; purge OFF |
| Diagnostics, reports, performance | `apps/admin/cloudfunctions/manageApplicationsV5/`, `docs/BASELINE_METRICS.md` | Selected source/mock checks | Admin diagnostic UI, packaged bytes and measured latency pending |
| Open-source UI | `apps/{guest,admin}/miniprogram/tdesign/`, `docs/THIRD_PARTY_NOTICES.md` | Licensed TDesign tag integrated | Starter Retail page/form/dialog adoption incomplete |

No cloud deployment, database migration, public push, or application publication is implied by any row.
