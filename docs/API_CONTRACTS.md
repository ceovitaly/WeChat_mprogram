# API contracts (current wire format; migration draft)

Admin `manageApplications` dispatches by `{action}` after resolving server-side staff role. `counter` allowlist is narrower than `admin`; `checkInGuest` and `manageStaff` independently authenticate. Guest calls `clientAuth` through the Admin-resource cross-AppID Cloud instance; server identity is `FROM_OPENID || OPENID`, never client-provided `_openid`. Admin/Guest `clientAuth` copies must remain identical until shared packaging is in place. Responses are currently mixed `{success,data?}` and `{success,code?,message?}`; new contracts must preserve legacy callers or use an explicit version.

| Operation | Inputs / significant outputs | Authority / invariants | Source |
|---|---|---|---|
| `submitRegistrationWithConfirmation` | `{eventId,registrationNoticeVersion:2,replacementConfirmation?}` → `{success,code?,previousRegistrations?,replacementConfirmation?,replacedEventIds?,retainedEventIds?}` | Guest OpenID; old free ticket remains on uncertainty. `REGISTRATION_CONFIRMATION_REQUIRED` is not a committed registration. A response with an unknown `code` is **not** success even if `success:true`. | `apps/guest/cloudfunctions/clientAuth/switchFreeRegistration.js`, `apps/guest/miniprogram/utils/freeRegistration.js` |
| `confirmArrival` | `{token,location?}` → `{success,already?,invalid?,reason?,code?,eventId?}` | Guest OpenID, signed rotating venue QR, event ownership and optional GCJ-02 geofence. Keep original first arrival timestamp. | `apps/admin/cloudfunctions/clientAuth/index.js` |
| `getGuestGeofenceState` / `reportGuestGeofence` | `{eventId,location?}` → `{success,state?,revoked?,stopped?}` | Current guest/visit, server time; no automatic paid revocation; frontend foreground consent. | `apps/admin/cloudfunctions/clientAuth/guestGeofence.js` |
| `beginCounterSession` | `{password,eventId,location}` → `{success,code?,...}` | Current Counter staff/session/event and venue geofence checked server-side; target 5.0 adds assignment ID, not yet implemented. | `apps/admin/cloudfunctions/manageApplications/counterSession.js` |
| `historyTimeline` / `getEventActivityReportFile` | `{eventId,venueId?,offset?,limit?}` → paged rows or verified base64 chunks | Admin only; XLSX and archive files private, never reveal unverified partial archive as complete. | `apps/admin/cloudfunctions/manageApplications/{index.js,activityHistory.js,activityArchive.js}` |
| `getPhone` | WeChat `code` → verified phone | `cloud.openapi.phonenumber.getPhoneNumber`; cross-AppID identity preserved. | `apps/admin/cloudfunctions/clientAuth/index.js` |
| Payments | `createOrder`, `confirmOrder`, `getMyOrders`, callback, gateway status | Protected. No schema or behavior changes without explicit approval. | `apps/admin/cloudfunctions/payments/index.js` |

See `FEATURE_REGISTRY.md` for the other existing actions. Per-action precise field schemas and error classifications are still open; do not treat this draft as authorization to deploy.
