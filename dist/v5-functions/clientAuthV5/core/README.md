# 2Night Core (Shared Core)

Pure, dependency-free domain rules shared by server packages and, where the
platform allows, by clients. Source of truth is TypeScript in `src/`; generated
CommonJS output is copied into each V5 cloud function package by
`node tools/sync-core.mjs` (requires an owner-approved build). Do not hand-edit
the generated `core/` folders inside `apps/*/cloudfunctions/`.

| Module | Responsibility |
|---|---|
| `eventTime` | single Shanghai event clock: ranges, overnight close, business day |
| `staffAssignment` | Counter assignment policy |
| `diagnostics` | finite error catalogue; never leaks raw exceptions |
