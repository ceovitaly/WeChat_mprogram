# 2Night Beta 5.0

- Work only in this `v5/` directory. Original Beta files and all Alpha files are read-only sources. The original Beta worktrees contain user changes; never reset or stage them.
- `apps/admin` and `apps/guest` are two independently openable native WeChat Mini Programs with their original AppIDs; both share the *production* CloudBase environment. Do not deploy, authenticate to cloud, modify production, preview, publish, run tests or builds without explicit owner approval.
- Payments, callback, merchant credentials, CHECKIN_SECRET and QR cryptography are protected. Never commit secrets, local private configs or data exports. Stage explicit paths and scan staged changes with Gitleaks.
- Read `docs/PROGRESS.md` before resuming; record real results and blockers after each phase. Maintain one implementation of each reusable rule; keep WeChat OpenID and the unique 2Night QR, ticket, Counter and reporting rules.
- A source-only Git push is not a deployment. Do not enable database cleanup or incompatible schema changes in the shared environment. Test and staged rollout require owner consent.
- For any third-party source, verify license and pin version/SHA in `docs/THIRD_PARTY_NOTICES.md` before copying. Keep third-party licenses and do not install dependencies without review.
