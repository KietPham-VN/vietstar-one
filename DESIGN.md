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
| Tokens, themes, typography, radii, motion | `packages/ui/src/theme.css` |
| Shared components | `packages/ui/src/components/*` (exported from `@vietstar/ui`) |
| Application shell, navigation, breadcrumbs | `apps/web/src/components/app-shell.tsx` on `AppShell` from `@vietstar/ui` |
| Public website frame, product card and page | `apps/web/src/pages/site/*`, `apps/web/src/components/catalog/*` |
| Compliance tests (axe WCAG 2.1 AA, keyboard, responsive) | `apps/web/e2e/design-system.spec.ts` |

Stack: React, Vite, Tailwind CSS v4, shadcn/ui-style components on Radix
primitives with `class-variance-authority` and `tailwind-merge`, Lucide React
icons, TanStack Router/Query/Form/Table, Connect-Query over the generated
protobuf clients. Fonts are self-hosted with `@fontsource` (no third-party
font or image requests).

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
classes (`slate-*`, `red-*`, ...) and hex values outside `theme.css` are not
allowed.

| Token | Light | Dark |
| --- | --- | --- |
| `background` | `#F5F6F7` | `#141719` |
| `surface` | `#FFFFFF` | `#181C1F` |
| `surface-subtle` | `#EEF1F5` | `#24282B` |
| `foreground` | `#24282B` | `#EEF1F5` |
| `muted` | `#5B5F62` | `#A8ABAF` |
| `faint` | `#71777D` | `#A8ABAF` |
| `border` / `border-strong` | `#E2E5E7` / `#B0B7BD` | `#2D3134` / `#43474A` |
| `primary` (Deep Forest Green) | `#183D32` | `#8DB3A5` |
| `primary-container` / `on-primary-container` | `#E5F4EC` / `#11372C` | `#11372C` / `#D1FAE9` |
| `success` / container | `#287D46` / `#E5F4EC` on `#005227` | `#A0F6B2` / `#003919` |
| `warning` / container | `#B7791F` / `#FFEEDE` on `#653E00` | `#FFDDB8` / `#472A00` |
| `error` / container | `#BC3838` / `#FFEDEB` on `#8D141B` | `#FFB4AB` / `#68000B` |
| `info` / container | `#3568A8` / `#EBF1FF` on `#014785` | `#D4E3FF` / `#00315F` |

The shell uses the approved **Solid Graphite** sidebar: `sidebar` `#24282B`,
inactive items `#B0B7BD`, active item `#183D32` with white text; it stays
graphite in both themes.

**Light is the default theme.** First visits, new users and browsers without
a saved choice get Light, also when the operating system or browser is in
dark mode. Users choose Light, Dark or System from the theme menu in every
top bar; only System follows `prefers-color-scheme`, and it keeps following
it while the page is open. The choice is remembered locally
(`vietstar.theme`: `light`, `dark` or `system`); a missing or unknown value
means Light. Dark is the `dark` class on `<html>`. `ThemeProvider` in
`@vietstar/ui` is the only place that decides the theme, and the script in
`index.html` applies the same rules before first paint (the server allows it
by hash in its Content Security Policy), so server-rendered pages never
flash. Earlier versions saved only explicit Light or Dark choices, so those
are kept; visitors who never chose used to follow the system and now start in
Light.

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
  toggle, breadcrumbs, `Ctrl+K` / `⌘K` quick search, theme menu
  and user menu. Content is capped at 1440 px with 16–24 px padding. A
  notification indicator is not shown until a notification service exists.
- **Page header** (`PageHeader`): `headline-lg` title, optional mono code or
  status badges, short description, right-aligned actions.
- **Tables** (`DataTable` on TanStack Table): 40 px sticky header on
  `surface-subtle`, 44 px rows, 1 px row dividers, horizontal scroll on narrow
  screens, server-side cursor pagination (`CursorPagination`, 10/25/50 rows).
  A `FilterToolbar` with `SearchInput` and selects sits above.
- **Forms** (TanStack Form + `FormField`): labels on top in `label-md`,
  required `*`, 36 px controls with a 1 px `border-strong` border, inline
  errors with `role="alert"`, two columns from 640 px, verb-based submit
  beside `Hủy`.
- **Buttons**: `primary`, `secondary`, `ghost`, `destructive`,
  `destructive-outline`, `link`; sizes 32 px (`sm`) and 36 px (`md`); icon
  buttons 32/36 px. Disabled is 45 % opacity; `loading` shows a spinner and
  sets `aria-busy`.
- **Feedback**: `Badge` (with `dot` for status), `Alert`, toasts bottom-right
  (`notify`; success/info auto-dismiss, errors persist), `ConfirmDialog`
  (`alertdialog`) for destructive actions, `Drawer` 480–560 px, `Skeleton` /
  `TableSkeleton` matching row height.
- **States**: every data view has loading, empty, error-with-retry,
  permission-denied (403, `PermissionDeniedState`) and session-expired
  (`SessionExpiredBanner` on the sign-in page) states.
- **Icons**: `lucide-react`, `strokeWidth` 1.75, 16–18 px, always
  `aria-hidden` next to a text label or inside a labelled button.

## Public website

The public website (`/`, `/products`, `/products/:slug`, `/contact`) uses the
same tokens, type scale and components as the application, in a simpler
frame (`apps/web/src/pages/site/site-layout.tsx`): a 56 px top bar with the
brand, three navigation links (active link underlined in `primary`),
theme and a link to the staff portal; content capped at 1152 px; a footer with
the contact details staff entered. The links stay on one row and never wrap or
scroll; below 768 px they and the theme choice move into a panel under the bar,
opened by a menu button (`aria-expanded`, closed by `Escape` or choosing a
link).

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
- Call and Zalo actions (`components/catalog/contact-actions.tsx`) appear
  only for numbers staff entered. Otherwise a link to the contact page stands
  in. On phones, product pages keep them in a bordered `surface` bar fixed to
  the bottom edge.
- Photographs use `srcSet` over the stored 480 px and 1600 px renditions. The
  gallery offers previous and next buttons, a position counter, and the large
  rendition in a new tab.
- While a product list loads it shows card-shaped `Skeleton` placeholders. A
  filtered search with no result offers to clear the filters; an empty
  catalog offers the contact page.
- The server renders each website page's title, description, canonical link,
  Open Graph tags and plain content (ADR 0005). Keep client-side titles
  (`useDocumentMeta`) in the same form: `{page} | {company}`.
- That server content is the first paint, so it uses the same top bar as
  the application, with the menu closed (`apps/server/src/website/render`,
  styled in `apps/web/src/index.css`, mirroring `site-header.tsx`). Change
  the site frame in both places;
  `e2e/website-first-paint.spec.ts` fails when they differ.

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

- WCAG 2.1 AA: 4.5:1 for text, 3:1 for large text and UI boundaries, in both
  themes. Verified with axe-core on every screen by the E2E suite.
- Visible focus rings on every interactive element; skip link to `#main`;
  `aria-current="page"` on the active navigation item; `aria-expanded` on
  toggles; `role="alert"` for errors.
- Keyboard: `Tab`/`Shift+Tab` order follows the layout, `Escape` closes
  menus, dialogs, drawers and the palette, arrow keys move within tabs, menus
  and the palette, `Ctrl+K` / `⌘K` opens quick search.

## Verification

Run the stack (API, Vite, Mailpit) and `task test:e2e` with
`E2E_ADMIN_IDENTIFIER` and `E2E_ADMIN_PASSWORD`. Set `E2E_SCREENSHOTS=1` to
write full-page screenshots of every screen in both themes and at tablet and
mobile widths to `apps/web/e2e/screenshots/` for side-by-side comparison
with the approved references.
