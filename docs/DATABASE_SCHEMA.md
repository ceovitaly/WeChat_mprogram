# Data schema (observed fields, migration draft)

CloudBase is shared with production Alpha. This document proposes **no production change**. A field's presence is not guaranteed on historical documents. Read access rules and live indexes have not been verified in the cloud.

| Collection | Existing uses / relevant fields | Ownership and safety |
|---|---|---|
| `staff` | role, name, password hash/plaintext legacy, lastOpenid, counter session/workedEventIds | Admin-authenticated write only; do not expose stored password; invitation/assignment fields are future migration |
| `venues` | name, password, passwordVersion, counterSession, geofence, gallery | Counter session lock and location config server-owned; preserve `venueId`/`venueName` cascade |
| `events` | date, startTime, endTime, endDate?, venueId, venueName, status, isClosed, deleting, ticket inventory, counts, archive marker | Server state and ticket counters authoritative; event may cross midnight |
| `promoters` | name, promo code, status, allocation | Cascade name references into guest and registration snapshots |
| `guests` | _openid, phone, profile, promoter, activeFree... | Guest client currently writes own record; future phone reservation must not merge historic duplicates automatically |
| `registrations` | eventId, eventDate/title, owner, ticketType, status, paid/order refs, arrivedAt, checkedInAt, freeEntryRevokedAt, guestGeofence | Do not physically delete for age; existing published Wallet reads live rows |
| `orders` | payment/order references and event/guest linkage | Protected payment lifecycle; never infer unpaid from a missing flag |
| `reports` | event reports, `activityHistoryReport`, metadata and private file IDs | Preserve unrelated report fields on updates; admin-only retrieval |
| `counter_session_history` | eventId, operationId, at, actor, reason, before/after, session/check-in/geofence actions | Server-only write and admin-gated read; purge disabled in Beta until verified migration |

Index candidates (not a command to create): `counter_session_history(eventId,at,_id)`, `registrations(eventId,_id)`, `registrations(_openid,eventId)`, `events(venueId,date)`, `orders(eventId)`, normalized phone reservation unique key. Compare against live indexes before proposing any new index. The checked-in `apps/admin/database/counter_session_history.indexes.json` lists eight proposed indexes; this does not prove deployment.
