# 2Night Glass — Design System (prototype stage, not approved)

Status: tokens and three key screens prototyped in `design/prototype-glass.html`. Nothing applied to app pages yet; owner approval required before rollout. Original intent preserved: premium light/dark surfaces, no compromise to Counter legibility, opaque fallback mandatory.

## Principles
1. Content first: glass never covers lists/scroll areas; translucency only on headers, sheets, badges. Opaque fallback when contrast < 4.5:1.
2. Native performance: no `backdrop-filter` over long lists; device check required on Android/Skyline.
3. Reuse before build: TDesign Mini Program (MIT) covers form/dialog/picker/busy states; 2Night keeps only unique pieces (QR overlay, arrival strip, report cards, session header).
4. One token source: CSS variables named `--td-*` map 1:1 to TDesign theme vars, so adoption later is a variable swap.

## Tokens (proposed)
| Token | Light | Dark | Use |
|---|---|---|---|
| `--td-bg-color-page` | `#F5F5F7` | `#0B0B0F` | page |
| `--td-bg-color-container` | `#FFFFFF` | `#16161C` | cards, opaque fallback |
| `--td-glass-bg` | `rgba(255,255,255,.62)` | `rgba(22,22,28,.55)` | headers/sheets + `backdrop-filter: blur(18px)` |
| `--td-glass-border` | `rgba(0,0,0,.08)` | `rgba(255,255,255,.12)` | glass edge 1px |
| `--td-text-color-primary` | `#111114` | `#F2F2F5` | text |
| `--td-text-color-secondary` | `#6B6B76` | `#9B9BA6` | captions |
| `--td-brand-color` | `#111114` | `#F2F2F5` | primary action, monochrome |
| `--td-success-color` | `#1FA971` | `#35C08A` | arrived / verified |
| `--td-warning-color` | `#E8A23D` | `#F0B35C` | pending / unassigned |
| `--td-error-color` | `#E34D59` | `#F26B76` | denied / outside geofence |
| `--td-radius-*` | 8 / 12 / 16 / 24 | same | chips, inputs, cards, sheets |
| `--td-font-size-*` | 12/14/16/20/24/32 px | same | caption→display |
| `--td-shadow-glass` | `0 8px 32px rgba(0,0,0,.10)` | `0 8px 32px rgba(0,0,0,.55)` | elevation |
| Motion | 150–250 ms; `prefers-reduced-motion` → 0 ms | | sheets, presses |

Type: system stack (`-apple-system, "PingFang SC", "Helvetica Neue", sans-serif`); no bundled Inter/Lucide. Spacing on 4 px grid.

## Key screens (prototyped)
- **Admin · Calendar** — glass header with business-date switcher, event cards with Counter assignment chip and entered/total counter, «+ Event» action.
- **Counter · Workspace** — assigned-event hero (title, shift window), Confirm Arrival strip with geofence state, guest list with arrived split, QR action; no venue/password step.
- **Guest · Feed** — cover imagery, glass date pager, event cards with availability, Wallet entry.

## Component map (TDesign → 2Night)
Pilot implemented: Guest Wallet ticket-kind label uses the physically vendored TDesign `t-tag` (`apps/guest/miniprogram/tdesign/tag/`). Other rows below remain proposals, not installed components.
| Need | TDesign | 2Night custom |
|---|---|---|
| Forms, pickers, dialogs, toasts | `t-input`, `t-picker`, `t-dialog`, `t-toast` | — |
| Buttons | `t-button` re-skinned | QR overlay, arrival strip |
| Lists | `t-cell`, `t-swipe-cell` | Counter arrived sections, report cards |
| Navigation | `t-navbar` glass variant | role-aware tab bar (existing) |
| States | `t-loading`, `t-empty` | session-expired sheet |

## Gates
Owner approves: (1) light/dark glass look, (2) monochrome brand action, (3) Counter hero layout. Then device checks (blur on Android/Skyline, contrast audit), TDesign base-library compatibility, and page-by-page migration starting with Counter Workspace. No application page has been restyled yet.
