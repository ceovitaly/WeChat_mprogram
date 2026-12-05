# Error contract proposal (not yet implemented)

TypeScript target: `{success:false,error:{errorCode,module,operation,requestId,message,retryable}}`; `message` must be safe for a client. Server logs may include sanitized diagnostic cause but never passwords, tokens, raw OpenID, GPS route or payment secrets. Keep legacy `code`/`message` until published clients can migrate; unknown codes fail closed.

| Domain | Proposed codes | Retry rule |
|---|---|---|
| Staff | `AUTH_INVITATION_EXPIRED`, `AUTH_OPENID_CONFLICT`, `STAFF_DISABLED`, `ASSIGNMENT_NOT_FOUND`, `ASSIGNMENT_OVERLAP` | Permission failures do not auto-retry |
| Counter | `COUNTER_SESSION_INVALID`, `COUNTER_ACCESS_DENIED` | Re-auth/restore; no silent fresh session |
| Geofence | `GEO_PERMISSION_DENIED`, `GEO_OUTSIDE_VENUE`, `GEO_FIX_STALE` | New fix when allowed; unknown is not outside |
| Registration | `REGISTRATION_CONFLICT` | Re-read booking and obtain fresh confirmation |
| Payment | `PAYMENT_STATUS_UNAVAILABLE` | Check order server-side; never issue ticket from client claim |
| Check-in | `CHECKIN_ALREADY_COMPLETED` | Return original arrival, no duplicate audit |
| Archive/report | `ARCHIVE_HASH_MISMATCH`, `REPORT_GENERATION_FAILED` | Retain source rows, retry after diagnosis |

Mapping of existing action-specific `code`, `invalid`, `reason`, thrown errors and client messages is still incomplete. Do not send a new envelope to old clients without versioning.
