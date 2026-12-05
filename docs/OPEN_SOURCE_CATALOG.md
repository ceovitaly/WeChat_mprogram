# Open-source candidates (no new code copied/installed)

Reuse order: existing 2Night → official WeChat APIs/types → narrowly selected upstream component. Evaluate version/SHA, transitive size, security and compatibility **before** adoption. Catalog is research, not a dependency manifest.

| Candidate | Verified license source | Decision |
|---|---|---|
| [Tencent TDesign Mini Program](https://github.com/Tencent/tdesign-miniprogram) | [MIT](https://raw.githubusercontent.com/Tencent/tdesign-miniprogram/develop/LICENSE) | Review selected forms/dialogs against native and Skyline; no whole-package import |
| [WeChat API typings](https://github.com/wechat-miniprogram/api-typings) | [MIT](https://raw.githubusercontent.com/wechat-miniprogram/api-typings/master/LICENSE) | Dev-only types if a pinned version supports target base library |
| [esbuild](https://github.com/evanw/esbuild) | [MIT](https://raw.githubusercontent.com/evanw/esbuild/master/LICENSE.md) | Build-time bundling only after owner permits build/installation |
| [Zod](https://github.com/colinhacks/zod) | [MIT](https://raw.githubusercontent.com/colinhacks/zod/main/LICENSE) | Compare bundle size against a hand-written narrow validator; not installed |
| [Better Auth](https://github.com/better-auth/better-auth) | [MIT](https://raw.githubusercontent.com/better-auth/better-auth/main/LICENSE.md) | Invitation lifecycle reference only; native WeChat OpenID remains |
| [Frappe HRMS](https://github.com/frappe/hrms) | [GPL-3.0](https://raw.githubusercontent.com/frappe/hrms/develop/license.txt) | Functional reference only; no code copying |
| [pretix](https://github.com/pretix/pretix) | [AGPL-3.0 plus exceptions](https://raw.githubusercontent.com/pretix/pretix/master/LICENSE) | Architecture/QA reference only; no code copying |
| Evnelo, Hi.Events, ExcelJS, Geolib, Pino, Lucide, Inter, Vitest | License/version not yet pinned and reviewed in this task | Reference candidates only; no copying/install |

Decisions after review: **ExcelJS** (MIT) rejected for Report 1/2/3 — the existing ~295-line XLSX writer is production-verified, dependency-free and fits the function size budget; ExcelJS adds a large dependency tree to every deploy. Revisit only if formatting requirements outgrow the writer. **TDesign Mini Program** (MIT) approved for targeted reuse of form/dialog/picker components in the Glass prototypes after base-library/Skyline compatibility check; no whole-package import, no install performed. **Better Auth / Frappe HRMS / Evnelo** remain design references (invitation lifecycle, shift-overlap rules, concurrent operations); no code copied because the existing 2Night CloudBase-transaction implementations are smaller and already match production contracts.

No third-party install scripts executed. Existing Alpha source/dependencies are inherited; their current licenses still require inventory before external distribution.
