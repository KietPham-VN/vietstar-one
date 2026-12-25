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
| POS frame and counter screens (`vs-pos` scale) | `apps/web/src/app/features/pos/*`, `apps/web/src/styles/pos.css` |
| Branch operations configuration, stock and figures | `apps/web/src/app/features/operations/*` |
| Staff sign-in page | `apps/keycloak-theme` (Keycloakify), on the same tokens |
| Reference screens, starters, state table, new-screen checklist | [docs/design/screen-patterns.md](docs/design/screen-patterns.md); gallery: `task dev:gallery` |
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
- **Moving between pages** (`shared/ui/route-feedback.ts`): a line at the top of the window and a dotted mark on the
  destination's link show at once that a page is opening; the current page stays marked until the new one is there.
  Only the new content fades in, inside its frame. Never a view transition, a full-page crossfade or a wait for an
  animation, and nothing for the first page, a filter, a jump on the page or input at the POS.
- No landing-page heroes, oversized type or generic dashboard filler inside
  the application.

## Color tokens

The owner selected the logo green `#1A4D00` on 17/12/2026. The brand hover is
`#123600`; brand containers use `#EDF5E7`. These are shared by the public website,
staff application and Keycloak presentation. Feedback colors keep their semantic roles.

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
| `primary` (Vietstar Coffee logo green) | `#1A4D00` |
| `storefront-brand-surface` (logo background as rendered in sRGB) | `#004E00` |
| `primary-container` / `on-primary-container` | `#EDF5E7` / `#123600` |
| `success` / container | `#287D46` / `#E5F4EC` on `#005227` |
| `warning` / container | `#B7791F` / `#FFEEDE` on `#653E00` |
| `error` / container | `#BC3838` / `#FFEDEB` on `#8D141B` |
| `info` / container | `#3568A8` / `#EBF1FF` on `#014785` |

The shell uses the approved **Solid Graphite** sidebar: `sidebar` `#24282B`,
inactive items `#B0B7BD`, active item `#1A4D00` with white text; it stays graphite.

**The frontend has one fixed light appearance.** It does not follow the operating
system or legacy saved preferences. There is no theme menu, provider, or
pre-paint theme script. The semantic tokens in `packages/design-tokens/tokens.json`
and the light color-scheme metadata in `apps/web/src/index.html` define the appearance.

## Typography

Be Vietnam Pro (Vietnamese subset) for interface text; Source Code Pro for
technical identifiers (IDs, usernames, IP addresses, request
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

Dates are shown as `dd/mm/yyyy HH:mm` in local time. The two audit lists are the exception: the server filters their
days in the business time zone (`Asia/Ho_Chi_Minh`, `BusinessDate`), so they show every time in that zone too, whatever
the device's own, and the filter bar says "theo giờ Việt Nam (UTC+07:00)". A period runs from 0001-01-02 to 9999-12-30,
the days whose start and end are representable instants; the screen and the server refuse any other. A form that records a time at a branch repeats it below the
field in the branch's time zone, with the zone named (`24/12/2026 17:58 · Giờ Việt Nam`).

The public storefront uses the larger `reading-*` tokens for customers who
need more comfortable reading. These are scoped to `vs-storefront`; staff
screens and the Keycloak theme keep the compact scale above. Be Vietnam Pro,
weights, colors and radii are shared. Do not implement this with browser zoom
or transform scaling.

| Public role | Size / line height | Weight |
| --- | --- | --- |
| Page heading | 28 / 36 | 600 |
| Storefront introduction heading in desktop landscape | 40 / 52 | 600 |
| Section heading | 24 / 32 | 600 |
| Small heading / product name | 20 / 28 | 600 |
| Body | 18 / 28 | 400 |
| Secondary text | 16 / 24 | 400 |
| Button / navigation label | 18 / 24 | 500 |
| Field / category label | 16 / 24 | 500 |
| Caption | 14 / 20 | 600 |

Public icons are 24 px with the same 1.75 px stroke. Controls are 48 px,
compact icon buttons are at least 44 px, and the website header is 72 px.
Below 1024 px navigation moves into the menu to keep enlarged labels readable.

## Layout and components

- **References**: a new screen starts from the closest reference in
  [docs/design/screen-patterns.md](docs/design/screen-patterns.md) and its pull request names that reference, or
  explains the exception. The document holds the anatomy, the data-state table and the checklist; `task dev:gallery`
  shows the references with synthetic data.
- **Spacing roles** (`size` group of `tokens.json`; use the role, not a number): `section` 16 px between the header,
  the filter bar and the blocks; `panel` 16 px side padding of a panel and padding of a form; `bar` 12 px in filter
  bars, panel headings and action rows; `fields` 16 px between fields; `actions` 8 px between buttons; `dialog` 20 px
  side padding of a dialog; `pos-gap` 8 px between two touch targets.
- **Shell**: 240 px sidebar collapsible to 64 px (tooltips in the rail);
  below 1024 px it becomes a slide-over drawer. 48 px top bar with collapse
  toggle, breadcrumbs, `Ctrl+K` / `⌘K` quick search and user menu. Content is capped at 1440 px with 16–24 px padding. A
  notification indicator is not shown until a notification service exists.
- **Page header** (`PageHeader`): `headline-lg` title, optional mono code or
  status badges, short description, right-aligned actions.
- **Tables** (`nz-table`): 40 px sticky header on
  `surface-subtle`, 44 px rows, 1 px row dividers, horizontal scroll on narrow
  screens, server-side cursor pagination (`CursorFooter`, 10/25/50 rows).
  A filter toolbar with a search input and selects sits above. A row that
  opens a detail page shows it without hovering: its name in the first column
  is a `text-primary` link, and its last column holds `DetailLink`
  (`Chi tiết ›`, named `Xem chi tiết <tên>`). The row itself is not a click
  target. The permission matrix is not a scrolling table: its count and column labels stick below the top bar, and
  below 768 px each group becomes a list of labelled actions. An action that does not exist is a dash with a text
  explanation, never a disabled checkbox.
- **List filters**: a bordered bar above the table with `role="search"`. Every field keeps a visible label
  above it, so its meaning stays after a choice; hints are short. A choice of up to about ten is a native select
  (`vs-native-select`); a longer one is `SearchSelect` (`vs-search-select`), an editable combobox with a listbox popup
  and a search that ignores accents, grouped by business area, with "Tất cả" first. `nz-select` is not used for either:
  it gives assistive technology no role, state or active option. Two days form one period (`DayRange`) and wrap together; a wrong period is explained and nothing is
  asked of the server. The second row (`ListStatus`) keeps its height: the resets, and the count announced with
  `role="status"`. The count says what the API knows: "25 người dùng trên trang này" for a cursor page, a total only
  for a list sent whole. Filters and order live in the address; a change starts again from the first page.
  A text typed and not applied yet goes with the next filter that changes and survives a new order. A branch or a
  resource in the address that cannot be found is said so and never widens the list; an unknown value of any other
  filter is dropped, and its field shows "Tất cả".
- **Sorting** (`SortHeader`, `th[vsSort]`): a button in the header with a neutral, ascending or descending arrow and
  `aria-sort`; the third press, or "Về thứ tự mặc định", returns to the list's own order. Below 1024 px "Sắp xếp theo"
  and a direction button in the filter bar do the same. The server orders the whole filtered list, texts in Vietnamese
  order and missing prices last; only a list sent whole is ordered in the browser. Menu order and the preparation
  priority are never sortable.
- **Forms** (Angular forms + `FormFieldFrame`): labels on top in `label-lg`,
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
same token package and components as the application, with the public reading scale above, in a simpler
frame (`apps/web/src/app/features/site/site-layout.ts`): a 72 px top bar with the
Vietstar Coffee logo, three navigation links (a 2 px underline sits 5 px below the active label)
and a white sign-in button; a footer with
the contact details staff entered. The links stay on one row and never wrap or
scroll; below 1024 px they move into a panel under the bar, opened by a menu
button (`aria-expanded`, closed by `Escape` or choosing a link). Below 640 px the
sign-in link moves into that panel too, so the bar holds only the logo and the menu button.

- The header uses the logo's `storefront-brand-surface` background with light text and focus
  outlines on every website page; the home page's introductory banner continues it. The home page uses one heading
  and a split introduction with the owner's showroom photograph of an espresso
  machine and grinder, above a plain list of what Vietstar sells. It includes
  the six existing category links, four photograph cards for the product lines
  (machines and grinders, barista accessories, cleaning tools, Vita coffee), two
  published-product shelves, the takeaway coffee cart, factual shopping guidance, the lead form
  and a contact CTA on the brand surface. A shelf with no published product is
  left out rather than shown as an empty box (loading and error states still show). A product line without a catalog
  category links to the contact page instead of an invented category.
  CTA. Section headings use `headline-md`; product cards stay shared with the
  catalog. Backgrounds may span the viewport; content stays aligned to `site-max`.
  Content containers grow with viewport width from `site-max` up to `content-max`
  (84vw between those bounds), keeping header, sections and footer aligned.
  The introductory banner and category strip together fill at least the viewport
  below the 72 px website header, so featured products appear only after scrolling.
  A grid lets the banner fill the remaining space after the category strip's
  natural height; long content can expand without clipping. Its gap and vertical padding scale with viewport width
  and height, respectively. Two columns start at 768 px in landscape; portrait
  and narrower screens stack text and photograph with natural content height.
  Typography retains the reading scale instead of shrinking with the viewport.
  Phones (below 640 px) show less rather than smaller: the introduction drops
  the list of what Vietstar sells (the category strip follows it), its actions
  stack at full width with the secondary one outlined, category links become
  one-row tiles with the icon beside the label, the shopping guidance is
  hidden, and the footer drops its category list. Catalog filters stack at
  full width.
  Homepage photographs are the owner's own (`apps/web/public/images/storefront`),
  described by what they show, and never replace catalog photographs. Do not
  add ingredient categories, testimonials, counters or
  business claims without actual data. The footer uses configured contact details.
- Product cards and pages show only data staff entered: photographs at 4:3
  on `surface-subtle`, category and condition, brand and model, the price in
  VND or "Liên hệ báo giá" when none is set, plain-text description and the
  specification table. The staff preview renders the same component.
- The contact page and the home page carry the lead form (`features/site/lead-form.ts`, ADR 0015): name, phone,
  an optional note and the consent wording the server serves, rendered with the page; native controls, inline errors
  and a `role="status"` confirmation. Staff work through the requests at **Khách để lại số** (`/admin/leads`),
  which opens each number in Zalo in a new tab and records the result: one select for the Zalo check and one checkbox
  for the contact, each showing what is recorded until the server confirms a change. A save blocks its own row only, says so there, and
  keeps the page and the filters. The automatic deletion time and
  the manual deletion are in the row's "Chi tiết". Below 1280 px the requests are stacked cards with 44 px targets.
- From 1024 px the contact page puts the contact details beside a wider lead form; below that they stack, with a link
  to the form. Each number is shown once, grouped, with one action.
- While nothing is published, "Nhận tư vấn" is the introduction's primary action and the catalog link the secondary
  one.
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

- **Website unreachable.** When the edge gets no answer it sends one static page of its own
  (`infra/config/caddy/unavailable.html`): the brand bar with the name as text, one panel with a heading, one sentence,
  "Thử lại", "Về trang chủ" and the HTTP status. It uses the token values and the reading scale directly, with the
  system font, because it can load nothing. No script, contact details, countdown or automatic reload.

## POS screens

The counter screens of branch operations use a third scope, `vs-pos` (`apps/web/src/styles/pos.css`), approved by
the owner on 18/12/2026 with the reference screens in
`docs/epics/multi-branch-sales-operations/reference-screens/`. It reuses the reading tokens and adds three sizes; no
new color, font, radius, shadow or motion exists for it.

| POS role | Value | Token |
| --- | --- | --- |
| Buttons, inputs, selects | 48 px high | `reading-control` |
| Icon-only buttons, steppers, tapped rows | at least 44 × 44 px | `reading-control-sm` |
| Space between two touch targets | at least 8 px | `pos-gap` |
| Menu item tile | at least 96 px high | `pos-tile` |
| Number-pad key | 64 px high | `pos-key` |
| Body text, item names | 16 / 24 | `reading-body-sm` |
| Labels, button text | 16 / 24, weight 500 | `reading-label-md` |
| Secondary text (notes, sizes), status tags | 14 / 20; nothing on a POS screen is smaller | `reading-label-sm` |
| Order total, amount due, change | 28 / 36, weight 600, `tabular-nums` | `reading-headline-lg` |
| Icons in buttons | 24 px, stroke 1.75 | `reading-icon` |

- **Scope.** The POS frame (`features/pos`): the order screen, adding an item, cash payment, the preparation list, the
  order history and opening a shift. Branch, menu, ingredient, recipe, stock and figures screens
  (`features/operations`) are ordinary staff screens in the compact scale.
- **Frame.** No sidebar: a 48 px bar with the branch, the signed-in employee, the open shift with the day and time it
  started (branch time zone, full date always visible), the switch between
  selling, preparation and the order history for users who may open more than one, and "Thoát POS" back to the
  dashboard. Below 1024 px the branch, employee and shift take a line of their own above the bar. Below 768 px the frame shows that the screen is too small; phones are out of scope. Desktop and landscape tablet are the primary layouts; the
  portrait tablet is fully supported. Nothing assumes a particular counter device.
- **Controls.** NG-ZORRO's control heights are compiled into its Less theme, so POS buttons are `vs-button` utilities,
  which follow the scope's `--size-control` (48 px), as on the public website. Dialogs are CDK dialogs
  (`shared/ui/dialog.ts`) with focus trapping and `Escape`. Status tags are the POS tag (text and icon, 14 px) because
  `nz-tag` is 12 px.
- **Order history.** A list, not `nz-table` (whose sizes are the compact scale): one row per order with its ticket,
  number, lines, time, the two status tags, the total and "Mở đơn" for users who sell. Its filters (payment status,
  business date) run on the server and stay in the address; pages follow the server's cursor with "Trước" and "Sau".
- **Two statuses.** Payment status and preparation status are two separate tags, each with text and an icon.
- **Money and quantities.** The server computes prices, totals, payments, change, stock and figures (BR-POS-022). The
  cash dialog's change before confirmation is a check value labelled as such; the server's change replaces it. The
  add-item sheet shows the unit price (size and modifiers) and its multiple by the quantity as "Tạm tính", labelled as
  a reference (owner's decision of 2026-12-24): `bigint` arithmetic, never sent, never a payable amount or a total; the
  server prices the line. Money is whole VND with `vi-VN` grouping; ingredient quantities are scaled integers shown with a decimal comma, never
  JavaScript `number` arithmetic (ADR 0013).
- **No double submission.** Every command carries an idempotency key that a retry of the same input reuses, and its
  button is busy (`aria-busy`) until the server answers.
- **Server unreachable.** A persistent banner "Mất kết nối máy chủ. Thao tác vừa rồi chưa được xác nhận; làm lại sẽ
  không bị ghi trùng." with a retry; nothing is shown as saved before the server confirmed it. W8's wording "Chưa có gì
  được lưu" is not used: when only the answer was lost the server did save, and the idempotent retry returns that result.

## Content and data

- The frontend uses Vietnamese only, with `vi-VN` formatting and direct copy;
  there is no translation layer or language selector.
  Tone is direct and factual: no marketing copy, no exclamation marks.
- Screens show real API data only. No fake statistics, KPI strips, sample
  records, invented permissions, or controls for operations the backend does
  not implement. Future business modules (machines, repair, warranty) are not
  shown as navigation or features until they exist. Branch sales and
  operations (POS, preparation, stock, recipes, daily figures) exist from
  increment 06.1 and show only what its backend implements: no cost, margin,
  profit or stock valuation, and no editing, deactivating or shift closing.
- Authorization in the UI is a convenience only; the server enforces every
  permission. Screens name a permission in Vietnamese (`permissionLabel` in
  `core/identity/permissions.ts`); its code is only the value sent to the server, and
  a code the application does not know is shown as is. The effective-permission inspector shows the permission, source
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

`task test:visual` checks the layout of the reference gallery without a stack, against rules and approved pictures
([Layout checks](docs/design/screen-patterns.md#layout-checks)); CI runs it for every change to the frontend.
