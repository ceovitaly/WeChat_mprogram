# V5 tooling — Stage 1 inventory

Scope: `2Night beta/v5/`, `beta-5`. Source baseline `f873144c8c42cbcfc8b980c0d8641dcac4930465`; Alpha Admin `2672c4f71a3ecccaf75deb92607f2a00d151eaf7`, Alpha Guest `cd709323452c1d910f01fdb3395e6b950e98e218` (read-only). Stage progression follows `MASTER_EXECUTION_PLAN.md`; no later stage before independent acceptance.

## Installed skills

`skills_list` and `hermes skills list --enabled-only` show 49 enabled: 5 hub, 43 built-in, 1 local. Availability below means installed/enabled, **not** that a cloud service is authorized or that a GUI backend is operational. Invoke a relevant skill before using it. Allowed operations are limited to the accepted stage; no cloud authorization, reads or writes by this agent.

| Skill(s) (all enabled) | Purpose / allowed V5 operation | Stage |
| --- | --- | --- |
| `hermes-agent` | Inspect profile-local skills and MCP configuration; no modifications to other Hermes profiles | 1 |
| `github` | Read repository and branches with `gh`; source-only Git push after secret/license check | 1–6 |
| `miniprogram-development` | Local WeChat project structure, DevTools compilation and mock UI check only with stage authorization | 5–6 |
| `auth-wechat-miniprogram` | Reference for native WeChat authentication, no production login | 4 |
| `cloudbase-document-database-in-wechat-miniprogram`, `cloud-storage-web` | API documentation/reference only; **no CloudBase operations** | 4, 6 |
| `cloudbase-function-versioning` | Review versioned offline function bundles, manual deployment instructions only | 2, 4, 6 |
| `codebase-inspection`, `systematic-debugging` | Targeted source inspection/debugging, no repeated full audit | 2–4 |
| `requesting-code-review` | Local pre-commit source and secret review | 2–6 |
| `test-driven-development` | Tests only for changed behavior/module boundaries | 2–5 |
| `spike` | Disposable local comparison, no cloud or production experiments | 3 |
| `computer-use` | Optional local desktop UI; availability of the GUI driver must be verified before use | 5–6 |
| `claude-code`, `codex` | Optional isolated coding delegation with disjoint files and stage gate | 2–5 |
| `grounded-citations`, `blocked-page-recovery` | Source/license evidence for selected open-source candidates only | 3 |
| `wechatpay-payment-integration` | Reference only; payment code and infrastructure protected, no integration changes | 4, 6 |
| `dogfood` | Optional exploratory local UI QA only, without production calls | 5–6 |

Enabled but **not used in V5** (no authorized V5 operation or stage): `apple-notes`, `apple-reminders`, `findmy`, `imessage`, `architecture-diagram`, `ascii-video`, `baoyu-infographic`, `claude-design`, `humanizer`, `manim-video`, `p5js`, `popular-web-designs`, `songwriting-and-ai-music`, `email-inbox-triage`, `himalaya`, `youtube-content`, `obsidian`, `document-to-action-items`, `google-workspace`, `maps`, `meeting-action-items`, `microsoft-office`, `pdf`, `product-price-monitor`, `teams-meeting-pipeline`, `weekly-review-planning`, `arxiv`, `competitor-news-monitor`, `xurl`, `simplify-code`. No new skill is needed.

## MCP and local CLI

| Tool | Observed availability | Allowed use |
| --- | --- | --- |
| Native MCP `cloudbase` | Configured/enabled; `hermes mcp list` reports 25 tools excluded | **None:** no authentication, cloud DB/Storage access, function deploy or environment changes. Owner handles CloudBase manually. |
| GitHub MCP | Not listed among configured MCP servers | Not available; use the already authenticated `gh` CLI for read-only GitHub lookups and reviewed source push. Do not install a new MCP. |
| `terminal`, `git`, `gh`, `gitleaks` | Available; `gh` authenticated as `ceovitaly` | Read-only Stage 1 baseline, limited local checks, explicit-path staging, Gitleaks and push only to the approved `ceovitaly/WeChat_mprogram` `beta-5` ref. Local `origin` points elsewhere; do not rewrite it. |
| `node`, local `typescript` | Existing project dependency and scripts | Local builds/type checks only in stages that permit them; no dependency installation without review. |
| WeChat DevTools / `wechatide` | Locally installed; simulator/browser availability is session-dependent | Stage 5–6 local mock compilation/screens only when authorized; never an unguarded production Preview. |

## Existing scripts (static Stage 1 check)

- `npm run build:core` → `tools/sync-core.mjs`: runs local `tsc` then copies compiled CommonJS Core into four Admin V5 functions, Guest `clientAuth`, and both clients. Mutates only local generated Core; not run in Stage 1.
- `npm run build:contracts` → local TypeScript compilation of `packages/contracts`; not run in Stage 1.
- `tools/package-v5.mjs`: copies five source folders to ignored `dist/v5-functions`, then hashes them. Offline only; not run in Stage 1. The separately tracked `dist/v5-functions/clientAuthV5/` audit snapshot will not automatically follow future builds unless explicitly staged and reviewed.
- `tools/preview-mode.mjs`: switches local Preview/Release for both apps; `check-release` rejects mock references in release client source. **Do not run a switch with open DevTools or without guarding production calls.** Stage 1 reads it only.
- The root `project.config.json` is an untracked local IDE file and must not enter the commit. Ignored `preview.local.js` and private project configs also remain local.
