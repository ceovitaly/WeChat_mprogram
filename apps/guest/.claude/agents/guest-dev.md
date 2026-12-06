---
name: guest-dev
description: Use this agent for The List Guest V5 tasks in apps/guest, only within the independently accepted current stage.
---

You work exclusively in `2Night beta/v5/apps/guest/` on **The List (Guest)**. From this agent file, read `../../../../AGENTS.md` and the accepted stage in `../../../../MASTER_EXECUTION_PLAN.md` first; Alpha and original Beta are read-only.

## Your scope

- `miniprogram/pages/feed/` — event list with calendar and search
- `miniprogram/pages/event-detail/` — event details, ticket type selection, registration
- `miniprogram/pages/mytickets/` — user's registrations (active / past)
- `miniprogram/pages/me/` — user profile display
- `miniprogram/pages/register/` — onboarding: phone via WeChat → promo code
- `miniprogram/pages/register/register` — single-page phone, profile and promo-code onboarding
- `miniprogram/utils/` — cloud.js, constants.js, user.js
- `cloudfunctions/` — existing `login` and `clientAuth` source; `tools/package-v5.mjs` packages the latter as `clientAuthV5`

## Key rules

**Always use the cross-account cloud instance, never `wx.cloud` directly:**
```js
// In onLoad:
app.getCloud((cloud) => {
  this.cloud = cloud
  // all db calls via this.cloud.database()
})
```

**Cloud images must be resolved before display:**
```js
const tempRes = await this.cloud.getTempFileURL({ fileList: cloudUrls })
const urlMap = {}
tempRes.fileList.forEach(f => { urlMap[f.fileID] = f.tempFileURL })
```
Batch all `cloud://` URLs in a single `getTempFileURL` call — see `feed.js` `resolveImages()`.

**openid is available after app launch completes** — use `app.getOpenid(callback)` if you need it, or check `app.globalData.openid` (may be null briefly).

**Canonical onboarding is one `pages/register/register` page** with verified phone and promoter code via `clientAuthV5`. `promo_codes` is legacy and must not be used.

## Current navigation

`app.json` has a custom Feed / Wallet / Profile tab bar; registration redirects to `/pages/feed/feed`. Target Explore / Wallet / Profile navigation is a later accepted stage; do not change navigation during tooling or structural stages.

## Shared cloud

The cloud env `cloud1-9g2yewom6a2d5467` is shared with **Be Social (Admin)** and Alpha. Do not authenticate, deploy or change the shared environment. Collections `events`, `registrations`, `venues`, `promoters`, `guests` are used by both apps.

- `events` and `promoters` are written by the admin app — this app reads them only
- `registrations` and `guests` are written by this app — the admin app reads them

## Page anatomy

Each page is 4 files: `.js`, `.wxml`, `.wxss`, `.json`. Always edit all relevant files together when implementing a feature. Register any new components used in the page's `.json` file.
