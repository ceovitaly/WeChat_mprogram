# Alpha feature registry → Beta 5

Source: Alpha Admin `2672c4f`, Guest `cd70932`. This inventory is **partial** until each action's exact input/output, collection and acceptance case is reviewed. Do not remove unlisted behavior. Strategy: KEEP = no behavioral change; MERGE = one shared implementation after parity proof; REUSE = existing modules; REPLACE = versioned behavior with a migration gate. `apps/` paths below are relative to the monorepo.

## UI and journeys
| Function | Alpha source | Strategy / Beta owner | Verify |
|---|---|---|---|
| Admin login and Counter role | `apps/admin/miniprogram/pages/register/`, `app.js`, `cloudfunctions/loginStaff/` | KEEP, then REPLACE by invitation + OpenID with migration of existing admin | Existing admin still logs in; invitation is single use |
| Calendar, current events, closed events | `apps/admin/miniprogram/pages/admin/{calendar,events,past-events}/` | KEEP → event domain | Overnight closure, venue grouping |
| Admin overview, Team, Stats, History | `apps/admin/miniprogram/pages/admin/{main,team,stats,history}/` | KEEP → role-aware UI | Every tab and link accessible |
| Venues, events, staff, guests, promoters editors | `apps/admin/miniprogram/packageAdmin/pages/admin/` | KEEP → modular Admin and assignments | CRUD, cascading names, permissions |
| Guest lists, financial, promoter and history reports | `apps/admin/miniprogram/packageAdmin/pages/admin/{event-guests,history-events,history-timeline,history-sessions}/` | KEEP → reports/history | All three reports, private Excel, live/archived history |
| Counter work/session, QR and NO SCAN | `apps/admin/miniprogram/pages/counter/work/` | KEEP → assigned-event workspace | Restore, expiry, manual admission, scan |
| Admin Reports/Ads placeholders | `apps/admin/miniprogram/pages/admin/{reports,ads}/` | KEEP as placeholders until product decision | No false functionality claims |
| Guest feed, gallery, event detail | `apps/guest/miniprogram/pages/{feed,gallery,event-detail}/` | KEEP → native pages | Event filtering, availability, image resolution |
| Guest Wallet, profile, registration, legal, webview | `apps/guest/miniprogram/pages/{mytickets,me,register,legal,webview}/` | KEEP | Free/paid history, privacy and cross-AppID login |
| Guest payments | `apps/admin/cloudfunctions/payments/`, `apps/guest/miniprogram/utils/pay.js` | KEEP, protected area | Paid status confirmed server-side; no behavior change |

## Cloud API action inventory
All entries have a shared verification criterion: deny wrong roles/IDs, preserve current response contracts for published clients, and test successful and concurrent paths before deployment. `manageApplications` actions reside in `apps/admin/cloudfunctions/manageApplications/index.js` unless a specific helper is noted.

| Domain / planned module | Actions and source | Strategy | Collection scope |
|---|---|---|---|
| History → history/archive | `historyVenues`, `historyEvents`, `historyTimeline`, `historySessions`, `getEventActivityReport`, `getEventActivityReportFile`; `activityHistory.js`, `activityArchive.js`, `activityXlsx.js` | REUSE | events, reports, counter_session_history |
| Counter → sessions | `beginCounterSession`, `prepareCounterVenue`, `heartbeatCounterSession`, `restoreCounterSession`, `endCounterSession`, `getCounterSession`, `forceCounterLogout`; `counterSession.js`, `checkInGuest/counterSession.js` | REUSE + assignment gate | venues, staff, events, registrations, counter_session_history |
| Venue/media → venues | `getVenues`, `saveVenue`, `deleteVenue`, `updateVenueGallery`, `verifyVenuePassword`, `getTempFileURLs` | KEEP, then MERGE | venues, events, storage |
| Events → events | `getEvents`, `getEventsWithGuestCounts`, `saveEvent`, `deleteEvent`, `closeEvent`, `cleanupClosedEventImages` | KEEP + versioned assignment | events, registrations, reports, history, storage |
| Guests → guests | `getAllGuests`, `getGuestsPage`, `deleteGuest`, `updateGuestPromoter`, `backfillGuestNames`, `getTeamCounts` | KEEP | guests, registrations, promoters, events |
| Promoters → promoters | `getPromoters`, `getPromoterGuestCounts`, `getEventPromoters`, `getPromoterGuests`, `createPromoter`, `updatePromoter`, `updatePromoterStatus`, `deletePromoter` | KEEP, then MERGE | promoters, guests, registrations, events |
| Registration/attendance → registrations | `getRegistrations`, `cleanupOrphanRegistrations`, `dedupeRegistrations`, `uncheckGuest`, `markAttendance`, `issueCheckinToken` | KEEP, protect audit | registrations, events, orders, staff, history |
| Reports → reports | `getEventReport` | KEEP | reports, registrations, events |
| Staff identity → staff-auth/staff-management | `loginStaff` and `manageStaff` actions `getPassword`, `getAll`, `add`, `update`, `delete` | KEEP then REPLACE by invitations | staff, venues, history |
| Manual admission → checkin | `checkInGuest` direct action | KEEP | registrations, events, staff, history |
| Guest identity and free entry → guest-auth/registrations | `getMe`, `getPhone`, `checkPhone`, `getTicketAvailability`, `submitRegistration`, `submitRegistrationWithConfirmation`, `completeRegistration`, `verifyPromoCode` in both `clientAuth/index.js` copies; `switchFreeRegistration.js`, `freeRegistrationPolicy.js` | MERGE after parity proof | guests, registrations, orders, events, promoters, history |
| Guest location/check-in → checkin/geofence | `getGuestGeofenceState`, `reportGuestGeofence`, `inspectCheckinToken`, `confirmArrival`, `getEvents`, `getEventDetail`, `getVenue`, `getVenueGalleries`, `resolveImages` in both `clientAuth/index.js` copies | MERGE, keep QR crypto | venues, events, registrations, history, storage |
| Paid ticket lifecycle → payments | `createOrder`, `confirmOrder`, `getMyOrders`, `handlePaidCallback`, `gatewayStatus` in `apps/admin/cloudfunctions/payments/` | KEEP, protected | orders, registrations, events, guests |
| Guest OpenID entry | `apps/guest/cloudfunctions/login/` | KEEP | no collection |

Current client direct database reads/writes are part of the feature, not proof of permission safety: Guest `guests`, `registrations`, `events`; Admin pages also use cloud calls. The action contracts and per-action input/outputs require a follow-up source-based matrix in `API_CONTRACTS.md`. No report here asserts tests passed.

## Beta 5 additions (versioned, Alpha-compatible)

| Function | Where | Notes |
|---|---|---|
| V5 function-name versioning | `apps/admin/cloudfunctions/{loginStaff,manageStaff,manageApplications,checkInGuest}V5/`, routed by `utils/request.js` | Original Alpha names untouched in the shared environment |
| Invitation login, auto-login | `loginStaffV5` actions `claimInvitation`, `auto` | Phone + one-time 24h code, OpenID binding in `staff_identity` |
| Event assignment | `manageApplicationsV5`: `getAssignedEvent`, `saveEvent` assignee/overlap checks; `assignment.js` | Counter Workspace opens the assigned event without venue password |
| Unified event clock | `packages/core/src/eventTime.ts` → packaged `core/` in each V5 function; Admin client `utils/format.js` mirrors it | Shanghai wall-clock, overnight close, 06:00 business day |
| Unified diagnostics | `manageApplicationsV5/errors.js` (`exposed`/`safeError`) | Raw exception text no longer reaches clients |
| Normalized phone search | `getGuestsPage` in `manageApplicationsV5` | Digits-only trailing-11 matching |

Registry status: all Alpha rows above remain KEEP/REUSE; no Alpha feature removed in V5. `prepareCounterVenue` and `verifyVenuePassword` are disabled **only** for V5 Counter callers (superseded by assignment); published Alpha clients keep using the original functions.
