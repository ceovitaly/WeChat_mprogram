# Deployment gate — NOT READY

No cloud functions, apps, database schemas or storage rules from `v5/` have been deployed. Alpha and original Beta share production CloudBase; **do not deploy Beta 5 code into that environment** as a development test. Owner alone performs CloudBase configuration, app compilation, release and rollback.

Before any manual deployment: complete feature parity and code review, obtain a separate test CloudBase environment, review privacy/WeChat permissions, repair and run regression tests and builds with owner consent, verify client package size and license notices, confirm Cloud Storage/database permissions and indexes, compare all payment and QR behavior against Alpha. Run the destructive archive purge only after separate authorization and recovery rehearsal; it currently defaults OFF.

Provisional staged order after the gate: (1) isolated environment and non-destructive schema; (2) backwards-compatible server functions from `apps/admin/cloudfunctions` and shared `clientAuth` package generated from its single source; (3) manual end-to-end testing; (4) Admin and Guest apps opened separately using `apps/admin/project.config.json` and `apps/guest/project.config.json`; (5) owner-controlled publication and rollback. Specific function lists/versions and database commands are pending implementation and review, not approved for use.
