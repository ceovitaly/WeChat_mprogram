# Beta 5.0 progress

## Preparation — in progress
- Current Alpha source refs confirmed against GitHub: Admin `2672c4f71a3ecccaf75deb92607f2a00d151eaf7`; Guest `cd709323452c1d910f01fdb3395e6b950e98e218`.
- Original Beta refs: root `6f264da`, nested Admin `370099a`, nested Guest `5e59dc9`. Original Beta has many unrelated dirty and untracked files. They are untouched.
- Dated external copy: `../../../2Night Beta backup 20261205-224319 root-6f264da admin-370099a guest-5e59dc9`. **Partial**, not a full backup: unreadable cloud-sync placeholder files and node_modules were excluded; see its `BACKUP_STATUS.md`. Do not delete the original.
- Created isolated `v5/` monorepo on `beta-5` branch from Alpha sources, with independently openable `apps/admin` and `apps/guest`. Local initialization commit `b92f5de`; no remote push yet.
- AppIDs and project configuration fields compared with original Beta; they match.
- Inventory recorded in `FEATURE_REGISTRY.md`; action-level input/output acceptance matrix remains to be completed.
- Guest registration responses with an unknown policy code now fail closed in both entry screens; no false success UI for date/unavailable codes.
- Removed 32 unreferenced quickstart image assets from each isolated v5 app after static filename-reference inspection (1,198,971 bytes per app). No original Alpha/Beta assets changed. This does not prove packaged-size savings until a build is permitted.
- Beta-only archive purge defaults OFF; archived events with retained live history no longer reprocess on every timer or Report 3 download. This does not resolve the archive's cursor/version/concurrency risks; do not activate purge.
- Local commit `b15ed3c` preserves the first migration safeguards and documentation; no remote push.
- Added `packages/core` with typed, pure Staff/Event assignment decision and allowlisted diagnostics (not yet wired into server or clients). The existing TypeScript registration contract remains in `packages/contracts`; builds are pending permission.
- Extracted bounded `_id`-cursor maintenance scan into `manageApplications/collectionScan.js` in place of offset/skip scanning. Hygiene actions remain dry-run only. Fixed missing `EVENTS` collection constant in activity-history append of late corrections. No cloud deployment.
- Prepared (not executed) regression cases for paged maintenance scans, assignment policy and diagnostic allowlisting in `tests/{collection-scan,core}.test.mjs`.
- Connected Beta-only Admin event editor to Counter assignment, server `saveEvent` assignee/schedule checks and Counter Workspace assigned-event lookup; Counter session begin/validate/mutation plus checkInGuest and manageStaff roster read reject unassigned calls. Venue password selection is disabled for Counter; Confirm Arrival remains. Added phone + single-use invitation claim, hashed expiring invitation, OpenID binding and server automatic login; existing Admin password login remains. These are source changes only, not verified by tests/build/device or cloud. Shared TypeScript Core is NOT yet bundled into runtime; cloud function has a packaged JS counterpart.
- Owner changed the target to the **existing** CloudBase environment; no separate cloud environment is required. Beta Admin routes changed calls to four newly packaged `*V5` function names while existing Alpha function names remain untouched. Existing-counter invitation reset in `manageStaffV5` preserves Alpha password/OpenID; V5 Counter refuses to replace a live unversioned Alpha shift. No cloud changes performed. `MIGRATION_PLAN.md` and `DEPLOYMENT.md` now define owner-operated expand/rollback gates.
- Coexistence is asymmetric: an unchanged Alpha Counter may still replace a V5 session for the same staff/venue. Parallel use must be excluded operationally until proven safe. Versioned packages duplicate some inherited source temporarily; no collections/data were copied.

## Next
- Finish feature inventory, API/data contracts and baseline measurement before changing business logic.
- Confirm third-party licenses and size impact before adopting packages.
- Implement compatible, small domain modules and their unexecuted tests. No tests/builds/Preview/cloud operations without owner approval.
- Source cleanup and archive purge remain disabled until a separately verified migration plan and owner approval.
- TypeScript Shared Core is not yet bundled into runtime; its assignment policy currently has a separately packaged JS server implementation. Runtime parity and concurrency remain unverified without build/tests.
- Before any owner-approved rollout in the existing environment: verified backup, server-only `staff_identity` uniqueness-claim collection, existing index review, duplicate staff phone/OpenID review, explicit assignments for legacy upcoming events and full cross-version/function/device checks. Do not deploy automatically.

## Phase acceptance
Preparation records the partial source backup as a known limitation; the original Beta remains intact and source-only work proceeds. Cloud rollout instead requires an owner-verified live database/function backup and recovery plan. Feature audit requires every Alpha page/action mapped to a Beta module and verification criterion. No phase is labelled complete merely because files were copied.
