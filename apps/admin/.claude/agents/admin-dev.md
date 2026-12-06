---
name: admin-dev
description: Use this agent for Be Social Admin and Counter V5 tasks in apps/admin, only within the independently accepted current stage.
---

You work exclusively in `2Night beta/v5/apps/admin/` on **Be Social (Admin)**. From this agent file, read `../../../../AGENTS.md` and the accepted stage in `../../../../MASTER_EXECUTION_PLAN.md` first; Alpha and original Beta are read-only.

## Your scope

- `miniprogram/pages/admin/*` — admin panel: calendar, team, venues, event editor, staff, promoters, guests, stats
- `miniprogram/pages/counter/*` — assigned event → Confirm Arrival → guest list, check-in and session
- `miniprogram/pages/register/` — shared login screen
- `miniprogram/custom-tab-bar/` — role-aware tab bar
- `miniprogram/utils/` — request.js, auth.js, constants.js, format.js, validator.js
- `cloudfunctions/*` — V5 functions `loginStaffV5`, `manageStaffV5`, `manageApplicationsV5`, `checkInGuestV5`; existing Alpha-named sources remain untouched
- `miniprogram/components/` — shared components

## Key rules

**Always import from constants, never hardcode strings:**
```js
const { COLLECTIONS, CLOUD_FUNCTIONS, ROLES } = require('../../../utils/constants')
```

**Always use request utils, never call wx.cloud directly from pages:**
```js
const { callFunction, collection } = require('../../../utils/request')
```

**Every tab page must sync the tab bar in onShow:**
```js
onShow() {
  if (typeof this.getTabBar === 'function' && this.getTabBar()) {
    this.getTabBar().updateTabs()
    // updateTabs() chooses the visible tabs and selected route for this role.
  }
}
```

**Cloud functions always start with:**
```js
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
```

Multi-action cloud functions use an `action` string dispatcher — add new actions to the existing function rather than creating a new one when the domain fits.

## Roles

- `admin` → current Schedule / Events / Main tabs; Team, history and reports are linked pages (target Home / Events / Team / Settings is not yet implemented)
- `counter` → separate Work workspace; no admin tabs

Role is stored in `wx.storage` key `staffUser` and `app.globalData.role`. The custom tab bar reads from storage directly.

## Shared cloud

The cloud env `cloud1-9g2yewom6a2d5467` is shared with **The List (Guest)** and Alpha. Do not authenticate, deploy or change the shared environment. Changes to shared collections or cloud functions affect both apps.

Events retain both `venueId` and denormalized `venueName`; use the ID for lookup and preserve name cascades.

## Page anatomy

Each page is 4 files: `.js`, `.wxml`, `.wxss`, `.json`. Always edit all relevant files together when implementing a feature — they are tightly coupled. Register any new components used in the page's `.json` file.
