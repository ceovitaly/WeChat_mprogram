# Deployment gate — NOT READY

Target is the **existing** CloudBase `cloud1-9g2yewom6a2d5467`; there is no separate environment. This is a staged plan, **not permission** to change production. Owner alone performs CloudBase operations, compiles/validates/publishes apps, and executes rollback. No V5 cloud function, schema or client has been deployed.

## Preconditions
- Owner-approved builds, regression/concurrency/device checks and review of Alpha-client compatibility. Record existing deployed function versions, DB/index/permission state, published app versions and verified cloud export/storage recovery points. Preserve all existing data and payment settings; no payment/QR/callback changes.
- Review duplicate Counter phones/OpenIDs and legacy event assignments. `staff_identity` is a new server-only uniqueness claim for OpenID, **not** a duplicate staff collection; owner approves creation/permissions in the current environment. Review existing `staff(phone)`, `staff(lastOpenid)`, `events(counterStaffId,date)` indexes and add only missing ones after approval.
- `ACTIVITY_HISTORY_PURGE` remains OFF. Do not start a live Counter shift during function/client transition. Verify migration prerequisites in `MIGRATION_PLAN.md`.

## Manual order (owner only, after gate)
1. Backup verified live database/function artifacts and record rollback handles. Prepare `staff_identity` and only approved indexes/permissions; no bulk rewrite.
2. Install **new** function names from folders under `apps/admin/cloudfunctions/`: `loginStaffV5/` → `loginStaffV5`; `manageStaffV5/` → `manageStaffV5`; `manageApplicationsV5/` → `manageApplicationsV5`; `checkInGuestV5/` → `checkInGuestV5`. Never upload V5 source over the original Alpha function names. Read back deployed names/versions and confirm originals unchanged.
3. Owner verifies Alpha published clients against original functions and rehearses V5 invitation, assignment, geofence, session, manual check-in, history and rollback with approved non-destructive data. If mismatch, stop before app release.
4. Review the existing Admin AppID in `apps/admin/project.config.json` and publish only after permission. Guest uses the existing AppID in `apps/guest/project.config.json`; no V5 Guest cloud function, payment or storage migration is authorized in this step. Manually check both apps after each approved release.
5. On fault, revert client to prior published version; stop calls to V5 functions. Preserve additive fields and claim records while investigating. Original function names continue serving Alpha. Never delete existing records as rollback.

Blockers: build/tests/device checks not authorized; cross-version behavior and shared-collection/index permissions not verified; Shared Core TS not bundled. Do not treat this plan as a deployment instruction to execute now.
