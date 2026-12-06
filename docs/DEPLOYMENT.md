# Deployment gate — NOT READY

Target is the **existing** CloudBase `cloud1-9g2yewom6a2d5467`; there is no separate environment. This is a staged plan, **not permission** to change production. Owner alone performs CloudBase operations, compiles/validates/publishes apps, and executes rollback. No V5 cloud function, schema or client has been deployed.

**Stage 2 gate:** deploying functions, changing CloudBase or publishing either app is prohibited. The steps below apply only after separate authorization and acceptance; the Guest source folder `apps/guest/cloudfunctions/clientAuth/` packages under the distinct deployed name `clientAuthV5`. Never replace Alpha `clientAuth`.

## Preconditions
- Owner-approved builds, regression/concurrency/device checks and review of Alpha-client compatibility. Record existing deployed function versions, DB/index/permission state, published app versions and verified cloud export/storage recovery points. Preserve all existing data and payment settings; no payment/QR/callback changes.
- Review duplicate Counter phones/OpenIDs and legacy event assignments. `staff_identity` is a new server-only uniqueness claim for OpenID, **not** a duplicate staff collection; owner approves creation/permissions in the current environment. Review existing `staff(phone)`, `staff(lastOpenid)`, `events(counterStaffId,date)` indexes and add only missing ones after approval.
- `ACTIVITY_HISTORY_PURGE` remains OFF. Do not start a live Counter shift during function/client transition. Verify migration prerequisites in `MIGRATION_PLAN.md`.

## Manual order (owner only, after gate)
1. Backup verified live database/function artifacts and record rollback handles. Prepare `staff_identity` and only approved indexes/permissions; no bulk rewrite.
2. After Stage 2 acceptance and separate rollout authorization, locally run `npm ci && npm run build:core && npm run build:server && node tools/package-v5.mjs`. Check `dist/v5-functions/SHA256.json` and all five folders contain compiled `core/`. Owner installs **new** function names from `dist/v5-functions/`: `loginStaffV5`, `manageStaffV5`, `manageApplicationsV5`, `checkInGuestV5`, `clientAuthV5`. Install each folder's pinned dependencies using its lockfile in the owner-controlled deploy process. Never upload over original Alpha names. Read back deployed names/versions and confirm originals unchanged.
3. Owner verifies Alpha published clients against original functions and rehearses V5 invitation, assignment, geofence, session, manual check-in, history and rollback with approved non-destructive data. If mismatch, stop before app release.
4. Review existing AppIDs in each `project.config.json` and publish only after permission. V5 Guest routes clientAuth to `clientAuthV5`; payment function remains untouched. Manually check both apps after each approved release.
5. On fault, revert client to prior published version; stop calls to V5 functions. Preserve additive fields and claim records while investigating. Original function names continue serving Alpha. Never delete existing records as rollback.

Blockers: cross-version behavior, device checks and shared-collection/index permissions not verified. Archive is retention-only (PURGE OFF) and concurrent source writes are not a transactional snapshot; never enable purge based on local mocks. `guests.phoneKey` requires owner-approved index/backfill before V5 Guest sign-in can be considered complete. Do not treat this plan as authorization to deploy.
