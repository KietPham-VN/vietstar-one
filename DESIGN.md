# Vietstar One — Industrial Enterprise design system

This is the authoritative design contract for every Vietstar One screen. It
condenses the approved design system (Stitch export
`vietstar_one_design_system.md`) and records how it is implemented in code.
When a generated mock-up and this document disagree, this document wins; the
exported HTML screens are visual references only and are never copied into
the application.

## Implementation

| Concern | Where |
| --- | --- |
| Tokens, typography, radii, motion | `packages/design-tokens/tokens.json`, generated into CSS variables, Tailwind utilities and NG-ZORRO Less variables (`packages/design-tokens/generated/`) |
| NG-ZORRO theme | `apps/web/src/styles/zorro.less` on the generated variables |
| Shared components | `apps/web/src/app/shared/ui/*` (page header, panel, form field, states, alerts, confirm dialog, cursor footer) |
| Application shell, navigation, breadcrumbs | `apps/web/src/app/features/shell/*` |
| Public website frame, product card and page | `apps/web/src/app/features/site/*` |
| Staff sign-in page | `apps/keycloak-theme` (Keycloakify), on the same tokens |
| Compliance tests (axe WCAG 2.1 AA, keyboard, responsive) | `apps/web/e2e/design-system.spec.ts` |

Stack: Angular 22 (standalone components, signals, zoneless, server-side
rendering for the website), NG-ZORRO for complex widgets (tables, tags,
buttons, messages) themed from the tokens, Tailwind CSS v4 utilities
generated from the same tokens, Lucide icons (`@lucide/angular`), and
Connect-ES clients generated from the protobuf contracts. Fonts are
self-hosted with `@fontsource` (no third-party font or image requests). The
React implementation this contract was first written for is in history at
`213da57`.

## Visual rules

- Flat, solid colors only. No gradients, glassmorphism, `backdrop-blur`,
  neumorphism, neon colors, decorative blobs or illustrations.
- Radii are 4 px (`rounded-xs`), 6 px (`rounded-sm`, the default) and 8 px
  (`rounded-md`). Larger radius utilities are capped at 8 px.
- Hierarchy comes from 1 px borders and tonal surfaces: workspace
  `background` under `surface` panels. Do not nest cards; use `Panel` once per
  section.
- Shadows only on transient overlays (menus, dialogs, drawers, toasts):
  `shadow-overlay` plus a 1 px border.
- Motion: 100 ms `ease-out` for state changes, 180 ms
  `cubic-bezier(0.2, 0, 0, 1)` for surfaces entering. Nothing bounces, loops
  or animates for decoration; `prefers-reduced-motion` disables motion.
- No landing-page heroes, oversized type or generic dashboard filler inside
  the application.

## Color tokens

Feature code uses semantic utilities only (`bg-surface`, `text-muted`,
`border-border`, `bg-primary`, `bg-error-container`, ...). Raw palette
classes (`slate-*`, `red-*`, ...) and hex values outside the design tokens are
not allowed.

| Token | Value |
| --- | --- |
| `background` | `#F5F6F7` |
| `surface` | `#FFFFFF` |
| `surface-subtle` | `#EEF1F5` |
| `foreground` | `#24282B` |
| `muted` | `#5B5F62` |
| `faint` | `#71777D` |
| `border` / `border-strong` | `#E2E5E7` / `#B0B7BD` |
| `primary` (Deep Forest Green) | `#183D32` |
| `primary-container` / `on-primary-container` | `#E5F4EC` / `#11372C` |
| `success` / container | `#287D46` / `#E5F4EC` on `#005227` |
| `warning` / container | `#B7791F` / `#FFEEDE` on `#653E00` |
| `error` / container | `#BC3838` / `#FFEDEB` on `#8D141B` |
| `info` / container | `#3568A8` / `#EBF1FF` on `#014785` |

The shell uses the approved **Solid Graphite** sidebar: `sidebar` `#24282B`,
inactive items `#B0B7BD`, active item `#183D32` with white text; it stays graphite.

**The frontend has one fixed light appearance.** It does not follow the operating
system or legacy saved preferences. There is no theme menu, provider, or
pre-paint theme script. The semantic tokens in `packages/design-tokens/tokens.json`
and the light color-scheme metadata in `apps/web/src/index.html` define the appearance.

## Typography

Be Vietnam Pro (Vietnamese subset) for interface text; Source Code Pro for
technical identifiers (permission keys, IDs, usernames, IP addresses, request
IDs). Numbers, dates and counts use `tabular-nums`.

| Utility | Size / line height | Weight |
| --- | --- | --- |
| `text-headline-lg` | 22 / 28 | 600 |
| `text-headline-md` | 18 / 24 | 600 |
| `text-headline-sm` | 15 / 20 | 600 |
| `text-body-md` (base) | 13 / 20 | 400 |
| `text-body-sm` | 12 / 16 | 400 |
| `text-label-lg` | 13 / 18 | 500 |
| `text-label-md` | 12 / 16 | 500 |
| `text-label-sm` | 11 / 14, uppercase section labels | 600 |
| `text-mono-sm` | 12 / 16, Source Code Pro | 500 |

Dates are shown as `dd/mm/yyyy HH:mm` in local time.

## Layout and components

- **Shell**: 240 px sidebar collapsible to 64 px (tooltips in the rail);
  below 1024 px it becomes a slide-over drawer. 48 px top bar with collapse
  toggle, breadcrumbs, `Ctrl+K` / `⌘K` quick search and user menu. Content is capped at 1440 px with 16–24 px padding. A
  notification indicator is not shown until a notification service exists.
- **Page header** (`PageHeader`): `headline-lg` title, optional mono code or
  status badges, short description, right-aligned actions.
- **Tables** (`nz-table`): 40 px sticky header on
  `surface-subtle`, 44 px rows, 1 px row dividers, horizontal scroll on narrow
  screens, server-side cursor pagination (`CursorFooter`, 10/25/50 rows).
  A filter toolbar with a search input and selects sits above.
- **Forms** (Angular forms + `FormFieldFrame`): labels on top in `label-md`,
  required `*`, 36 px controls with a 1 px `border-strong` border, inline
  errors with `role="alert"`, two columns from 640 px, verb-based submit
  beside `Hủy`.
- **Buttons**: `primary`, `secondary`, `ghost`, `destructive`,
  `destructive-outline`, `link`; sizes 32 px (`sm`) and 36 px (`md`); icon
  buttons 32/36 px. Disabled is 45 % opacity; `loading` shows a spinner and
  sets `aria-busy`.
- **Feedback**: tags (`nz-tag`) for status, `ErrorAlert` and
  `ChangedElsewhereAlert`, messages (`NzMessageService`; success/info
  auto-dismiss, errors persist), `ConfirmDialog` (`alertdialog`) for
  destructive actions, drawers 480–560 px, `TableSkeleton` matching row
  height.
- **States**: every data view has loading, empty, error-with-retry,
  permission-denied (403, `PermissionDeniedState`) and session-expired
  (`SessionExpiredBanner` on the sign-in page) states.
- **Icons**: `@lucide/angular`, `strokeWidth` 1.75, 16–18 px, always
  `aria-hidden` next to a text label or inside a labelled button.

## Public website

The public website (`/`, `/products`, `/products/:slug`, `/contact`) uses the
same tokens, type scale and components as the application, in a simpler
frame (`apps/web/src/app/features/site/site-layout.ts`): a 56 px top bar with the
brand, three navigation links (active link underlined in `primary`)
and a sign-in link; content capped at 1152 px; a footer with
the contact details staff entered. The links stay on one row and never wrap or
scroll; below 768 px they move into a panel under the bar, opened by a menu
button (`aria-expanded`, closed by `Escape` or choosing a link).

- The home page states what Vietstar sells in one `headline-lg` heading and a
  short paragraph, then links to categories and shows the latest published
  products. No hero image, slogans, counters, testimonials or invented
  claims.
- Product cards and pages show only data staff entered: photographs at 4:3
  on `surface-subtle`, category and condition, brand and model, the price in
  VND or "Liên hệ báo giá" when none is set, plain-text description and the
  specification table. The staff preview renders the same component.
- Contact details appear only when entered under **Thông tin liên hệ**; an
  empty field is hidden rather than filled with a placeholder.
- Call and Zalo actions (`features/site/catalog-ui.ts`) appear
  only for numbers staff entered. Otherwise a link to the contact page stands
  in. On phones, product pages keep them in a bordered `surface` bar fixed to
  the bottom edge.
- Photographs use `srcset` over the stored 480 px and 1600 px renditions. The
  gallery offers previous and next buttons, a position counter, and the large
  rendition in a new tab.
- While a product list loads it shows card-shaped `Skeleton` placeholders. A
  filtered search with no result offers to clear the filters; an empty
  catalog offers the contact page.
- The server renders each website page's title, description, canonical link,
  Open Graph tags and content (ADR 0005), with Angular server-side
  rendering (`apps/web/src/server.ts`); titles and meta tags come from
  `features/site/seo.ts` in the form `{page} | {company}`.
- The server-rendered document is the first paint and the browser hydrates
  it rather than replacing it, so the site frame exists once
  (`site-layout.ts`, menu closed). `e2e/website-first-paint.spec.ts` fails
  when the unstyled or pre-hydration document differs from the application.

## Content and data

- The frontend uses Vietnamese only, with `vi-VN` formatting and direct copy;
  there is no translation layer or language selector.
  Tone is direct and factual: no marketing copy, no exclamation marks.
- Screens show real API data only. No fake statistics, KPI strips, sample
  records, invented permissions, or controls for operations the backend does
  not implement. Future business modules (machines, repair, inventory, sales,
  warranty, POS) are not shown as navigation or features until they exist.
- Authorization in the UI is a convenience only; the server enforces every
  permission. The effective-permission inspector shows the key (mono), source
  (`Vai trò` / `Cấp trực tiếp`), scope, expiry and the resulting decision
  (`Cho phép` / `Từ chối`).

## Accessibility

- WCAG 2.1 AA: 4.5:1 for text, 3:1 for large text and UI boundaries, in the fixed light appearance. Verified with axe-core on every screen by the E2E suite.
- Visible focus rings on every interactive element; skip link to `#main`;
  `aria-current="page"` on the active navigation item; `aria-expanded` on
  toggles; `role="alert"` for errors.
- Keyboard: `Tab`/`Shift+Tab` order follows the layout, `Escape` closes
  menus, dialogs, drawers and the palette, arrow keys move within tabs, menus
  and the palette, `Ctrl+K` / `⌘K` opens quick search.

## Verification

Run the [candidate stack](docs/deployment/candidate.md) (server, web,
Keycloak, Mailpit) and `task test:e2e` against it, with `E2E_ADMIN_IDENTIFIER`
and `E2E_ADMIN_PASSWORD` from the environment. Set `E2E_SCREENSHOTS=1` to
write full-page screenshots of every screen in the fixed light appearance and at tablet and
mobile widths to `apps/web/e2e/screenshots/` for side-by-side comparison
with the approved references.
