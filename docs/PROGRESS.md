# Beta 5.0 progress

## Preparation — in progress
- Current Alpha source refs confirmed against GitHub: Admin `2672c4f71a3ecccaf75deb92607f2a00d151eaf7`; Guest `cd709323452c1d910f01fdb3395e6b950e98e218`.
- Original Beta refs: root `6f264da`, nested Admin `370099a`, nested Guest `5e59dc9`. Original Beta has many unrelated dirty and untracked files. They are untouched.
- Dated external copy: `../../../2Night Beta backup 20261205-224319 root-6f264da admin-370099a guest-5e59dc9`. **Partial**, not a full backup: unreadable cloud-sync placeholder files and node_modules were excluded; see its `BACKUP_STATUS.md`. Do not delete the original.
- Created isolated `v5/` monorepo on `beta-5` branch from Alpha sources, with independently openable `apps/admin` and `apps/guest`. No remote push yet.
- AppIDs and project configuration fields compared with original Beta; they match.

## Next
- Finish feature inventory, API/data contracts and baseline measurement before changing business logic.
- Confirm third-party licenses and size impact before adopting packages.
- Implement compatible, small domain modules and their unexecuted tests. No tests/builds/Preview/cloud operations without owner approval.
- Source cleanup and archive purge remain disabled until a separately verified migration plan and owner approval.

## Phase acceptance
Preparation requires readable backup of all files (currently blocked by cloud-sync placeholders), complete provenance and preserved configuration. Feature audit requires every Alpha page/action mapped to a Beta module and verification criterion. No phase is labelled complete merely because files were copied.
