# Data schema (observed fields, migration draft)

CloudBase is shared with production Alpha. This document proposes **no production change**. A field's presence is not guaranteed on historical documents. Read access rules and live indexes have not been verified in the cloud.

| Collection | Existing uses / relevant fields | Ownership and safety |
|---|---|---|
| `staff` | role, name, phone, password hash/plaintext legacy, lastOpenid, identityBound, temporaryPasswordHash, temporaryPasswordExpiresAt, assignmentGuardAt, counter session/workedEventIds | Admin-authenticated write only; temporary invitation code is hashed and removed on claim; require normalized unique Counter phone before issuing invitation |
| `staff_identity` (NEW, Beta-only prerequisite) | document ID = SHA-256(OpenID), staffId, boundAt | Server-only read/write; no client permissions. Owner must create in an isolated environment before activating Beta identity; never in shared production without separate approval |
| `venues` | name, password, passwordVersion, counterSession, geofence, gallery | Counter session lock and location config server-owned; preserve `venueId`/`venueName` cascade |
| `events` | date, startTime, endTime, endDate?, venueId, venueName, counterStaffId, status, isClosed, deleting, ticket inventory, counts, archive marker | `counterStaffId` required on Beta save; schedule overlap checked inside transaction; event may cross midnight |
| `promoters` | name, promo code, status, allocation | Cascade name references into guest and registration snapshots |
| `guests` | _openid, phone, profile, promoter, activeFree... | Guest client currently writes own record; future phone reservation must not merge historic duplicates automatically |
| `registrations` | eventId, eventDate/title, owner, ticketType, status, paid/order refs, arrivedAt, checkedInAt, freeEntryRevokedAt, guestGeofence | Do not physically delete for age; existing published Wallet reads live rows |
| `orders` | payment/order references and event/guest linkage | Protected payment lifecycle; never infer unpaid from a missing flag |
| `reports` | event reports, `activityHistoryReport`, metadata and private file IDs | Preserve unrelated report fields on updates; admin-only retrieval |
| `counter_session_history` | eventId, operationId, at, actor, reason, before/after, session/check-in/geofence actions | Server-only write and admin-gated read; purge disabled in Beta until verified migration |

Index candidates (not a command to create): `counter_session_history(eventId,at,_id)`, `registrations(eventId,_id)`, `registrations(_openid,eventId)`, `events(venueId,date)`, `orders(eventId)`, normalized phone reservation unique key. Compare against live indexes before proposing any new index. The checked-in `apps/admin/database/counter_session_history.indexes.json` lists eight proposed indexes; this does not prove deployment.

Beta 5 owner-only setup in a **separate** CloudBase environment: create `staff_identity` with server-only permissions; review indexes `staff(phone)`, `staff(lastOpenid)`, `events(counterStaffId,date)` and historical Counter phone duplicates. Legacy events need explicit assignments before Counter can enter. No schema or collection operation was performed here.
