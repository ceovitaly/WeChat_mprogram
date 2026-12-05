# Beta 5 migration gate

1. Keep original Beta and dated external snapshot; snapshot lacks inaccessible cloud-sync placeholders. Preserve Alpha source SHAs in `PROGRESS.md`. Do not modify Alpha or its remote branches.
2. Inventory every Alpha UI/API/collection action and map it to a Beta module with an executable acceptance case. No removed behavior without owner approval.
3. Implement pure typed contracts and small domain boundaries behind unchanged cloud action names. Keep published Alpha clients compatible with the **shared** CloudBase environment. Do not mix JS build output or server secrets into mini-program packages.
4. Check third-party licenses and size costs before copying/installing code. Confirm native WeChat capabilities on devices; retain WebView fallback for unsupported Skyline features.
5. A separate owner-approved CloudBase test environment is needed before any cloud deployment or destructive migration. The existing AppIDs point at a shared environment; folder separation is **not** cloud isolation.
6. Prepare non-destructive schema/index migrations, rollback instructions, role/privacy permissions and full regression/concurrency tests. Do not execute builds/tests/Preview/cloud operations until authorized.
7. Release sequence after approval: deploy backward-compatible server functions and rules in an isolated environment; test; publish Guest/Admin clients in coordinated order; monitor; only then discuss opt-in history purge and registration migration. Payment changes require separate authorization.
8. Rollback: restore Git branch and previously published app versions; restore server functions from owner-held verified artifacts. Git backup alone does not roll back cloud database changes. Never enable purge until archive recovery has been rehearsed.

Gate status: **blocked** by incomplete backup, incomplete action-level mapping, absent test execution, absent isolated cloud environment and owner decisions on production/privacy/design. Safe source-only work can continue.
