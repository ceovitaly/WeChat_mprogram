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

## Next
- Finish feature inventory, API/data contracts and baseline measurement before changing business logic.
- Confirm third-party licenses and size impact before adopting packages.
- Implement compatible, small domain modules and their unexecuted tests. No tests/builds/Preview/cloud operations without owner approval.
- Source cleanup and archive purge remain disabled until a separately verified migration plan and owner approval.
- Assignment persistence, staff identity binding, server integration and UI are not yet implemented. Static review cannot prove scan consistency under concurrent writes; no destructive path is enabled.

## Phase acceptance
Preparation requires readable backup of all files (currently blocked by cloud-sync placeholders), complete provenance and preserved configuration. Feature audit requires every Alpha page/action mapped to a Beta module and verification criterion. No phase is labelled complete merely because files were copied.
