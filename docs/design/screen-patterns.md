# Screen patterns

How to build a new screen from what is already there. [DESIGN.md](../../DESIGN.md) sets the rules; this page names the
screen to start from, what its parts are, and where today's screens differ. (Issue #115, epic #114.)

- [The gallery](#the-gallery): real components with synthetic data
- [Which reference to extend](#which-reference-to-extend)
- [Anatomy](#anatomy): headings, actions, spacing, labels, units, validation, destructive actions, focus, widths
- [Data states](#data-states): the decision table
- [Checklist for a new screen](#checklist-for-a-new-screen)
- [Layout checks](#layout-checks): what CI compares, running it, changing an approved picture
- [Measuring navigation](#measuring-navigation): the baseline of issue #119
- [Inventory](#inventory): every screen family, its shared parts and its differences

## The gallery

```
task dev:gallery        # http://localhost:4300, no backend needed
```

It is a separate build target (`web:gallery` in `apps/web/angular.json`) over `apps/web/src/testing/gallery`: the
application's components, query layer, styles and NG-ZORRO set-up, over an in-memory backend. It adds no component
library and no wrapper. The files in `starters/` are meant to be copied; the other pages show existing screens.

| Address | `data-testid` | Shows | Code to extend |
| --- | --- | --- | --- |
| `/` | `gallery-index` | links to everything below and to the Keycloak page | |
| `/foundations` | `gallery-foundations` | text roles, spacing roles, staff controls beside POS controls (`controls-staff`, `controls-pos`) | `packages/design-tokens/tokens.json` |
| `/staff-list` | `gallery-staff-list` | filter bar, sorting, table, cursor pages, empty and no match (`/staff-list?q=khong-co`) | [`starters/staff-list.ts`](../../apps/web/src/testing/gallery/starters/staff-list.ts) |
| `/staff-form` | `gallery-staff-form` | required fields, unit, hint, validation, action row | [`starters/staff-form.ts`](../../apps/web/src/testing/gallery/starters/staff-form.ts) |
| `/staff-detail/p-01` | `gallery-staff-detail` | facts, a destructive action and its confirmation dialog ("Lưu trữ") | [`starters/staff-detail.ts`](../../apps/web/src/testing/gallery/starters/staff-detail.ts) |
| `/report` | `gallery-report` | the application's daily figures screen | [`figures-page.ts`](../../apps/web/src/app/features/operations/figures/figures-page.ts) |
| `/leads` | `gallery-leads` | the application's contact requests: a table from 1280 px, stacked cards below | [`leads-page.ts`](../../apps/web/src/app/features/catalog/leads/leads-page.ts) |
| `/states` | `gallery-states` | every data state; each has an anchor and a test id (`/states#refresh`, `state-refresh`) | [`pages/states-page.ts`](../../apps/web/src/testing/gallery/pages/states-page.ts) |
| `/pos-sheet` | `gallery-pos-sheet` | the POS add-item sheet, opened from a tile (`tile-i-1`) | [`add-item-dialog.ts`](../../apps/web/src/app/features/pos/add-item-dialog.ts) |
| `/public-card` | `gallery-public-card` | public product cards: photo, no photo, long name, no price | [`catalog-ui.ts`](../../apps/web/src/app/features/site/catalog-ui.ts) |

The Keycloak pages are another application with its own preview: `task theme:dev`, then
<http://127.0.0.1:4210/?page=login.ftl> (`&variant=invalid` for the error state). Its screenshots are in
[`apps/keycloak-theme/docs/screenshots`](../../apps/keycloak-theme/docs/screenshots/login-desktop.png).

**For browser checks.** The data is fixed, the clock starts at 20/12/2026 10:15 in Vietnam on every load, and generated
element ids repeat (`fixed-environment.ts`). There is no network request other than the gallery's own files.
`bun run --filter @vietstar/web gallery:build` writes static files to `apps/web/dist/gallery/browser`; serve them with
`index.html` as the fallback. Use Playwright's `timezoneId: 'Asia/Ho_Chi_Minh'` and `reducedMotion: 'reduce'`. The clock
runs on after loading, so do not compare a picture that shows seconds.

**Never in production.** `tsconfig.app.json` excludes `src/testing`, `src/styles/application.css` keeps its classes out of the application's
stylesheet, and `bun run check:bundle` (part of `task verify:web`) fails when any file of the production build contains a
source from `src/testing`. `gallery.spec.ts` renders every page in the unit tests, so the gallery cannot rot.

## Which reference to extend

| You are building | Start from | Also look at |
| --- | --- | --- |
| A staff list | `/staff-list` | `features/catalog/products/products-admin-page.ts` |
| A create form | `/staff-form` | `features/operations/branches/branch-create-page.ts` |
| An edit form | `/staff-form` | `features/identity/users/user-profile.ts` (version, "changed elsewhere", save enabled once changed) |
| A detail page | `/staff-detail/p-01` | `features/operations/branches/branch-detail-page.ts` (tabs) |
| A report | `/report` | `features/operations/figures/figure-table.ts` |
| A short form of one to three fields | `shared/ui/dialog.ts` | `features/operations/branches/branch-tables.ts` |
| A confirmation | `shared/ui/confirm-dialog.ts` | `/staff-detail/p-01` |
| A POS sheet or dialog | `/pos-sheet` | `features/pos/cash-dialog.ts` |
| A public page | `/public-card` | `features/site/products-page.ts` |
| A sign-in page | the Keycloak preview | `apps/keycloak-theme/src/login/pages/login` |

Paths starting with `features/` or `shared/` are under `apps/web/src/app/`. Use NG-ZORRO directly (`nz-button`, `nz-input`,
`nz-table`, `nz-tag`, `nz-alert`, `nz-tabs`); add to `shared/ui` only behaviour that two screens share.

## Anatomy

**Headings.** One `h1` per page, from `vs-page-header` (`text-headline-lg`); a panel title is an `h2`
(`text-headline-sm`). The title is a noun ("Sản phẩm") or the verb of the task ("Thêm sản phẩm"). The description is one
sentence of fact, or nothing. A detail page puts the link back to its list above the header.

**Action placement.** The page's one primary action is on the right of the header. A form's actions are in the panel's
last row, on the right: "Hủy", then the verb ("Tạo sản phẩm", not "Lưu" or "OK" when creating). An action on one row
is in the row's last column. On a narrow screen the header's actions wrap below the title and stay on the left.

**Spacing.** Use the role, not a number:

| Role | Value | Where | Utilities |
| --- | --- | --- | --- |
| `section` | 16 px | page header, filter bar and blocks, one below the other | `mb-section`, `space-y-section`, `gap-section` |
| `panel` | 16 px | side padding of a panel; padding of a form | `px-panel`, `p-panel` |
| `bar` | 12 px | filter bar; top and bottom of a panel heading and an action row | `p-bar`, `py-bar`, `gap-bar` |
| `fields` | 16 px | between the fields of a form | `gap-fields` |
| `actions` | 8 px | between neighbouring buttons | `gap-actions` |
| `dialog` | 20 px | side padding of a dialog | `px-dialog` |
| `pos-gap` | 8 px | the least space between two POS touch targets | `gap-pos-gap` |

They are in the `size` group of `packages/design-tokens/tokens.json`; `bun run --filter @vietstar/design-tokens generate`
writes the CSS variables and the utilities. The shared page header, panel and dialogs use them. An older screen that
writes `mb-4` or `px-4` has the same distance; change it when you change that screen.

**Labels.** Always visible, above the control, never only a placeholder. A form uses `vs-form-field` (`text-label-lg`,
`*` when required); a filter uses `text-label-md text-muted`. A long label wraps; it is not cut. Options say what they
are ("Tất cả", "Chọn nhóm").

**Units.** In the label or the column heading, in brackets: "Giá (VND)", "Số lượng (kg)". Never typed into the field. A
number field has `inputmode="numeric"` (`decimal` for quantities), is right-aligned and `tabular-nums`; so is a number
column, heading included. Money is whole VND (`58.000`); a quantity has a decimal comma (`12,5`). A missing value is
"—", never 0. A fact outside a table carries its unit: "128.500.000 VND".

**Validation.** Signal Forms, with the rules in the form's schema. A message appears under its field once the field was
left or the form was submitted; it says what to do ("Nhập số tiền là số nguyên, ví dụ 12.500.000."). Connect it with
`aria-describedby` (`describedBy`) and `aria-invalid`. The server's answer goes in `vs-error-alert` at the top of the
form, and what was typed stays. A create command carries an idempotency key.

**Destructive actions.** `nzDanger`, never the primary style, and never beside "Lưu" in a form's action row. They always
go through `vs-confirm-dialog`: the title asks ("Lưu trữ sản phẩm?"), the text names the record and says what follows and
whether it can be undone, and the button repeats the verb. Focus starts on "Hủy". When the server refuses, the dialog
stays open with the reason.

**Keyboard focus.** The global `:focus-visible` ring; never remove it or draw another. The tab order is the reading order.
A dialog takes the focus, keeps it, closes on `Escape` and gives it back (both dialogs do). Do not disable a submit button
because of invalid fields: submitting shows what is missing.

**Responsive behaviour.** The staff content column is 358 px wide on a 390 px phone, 736 px at 1024 px (the 240 px
sidebar appears there) and 1075 px at 1363 px.

| Part | 390 px | 1024 px | 1363 px |
| --- | --- | --- | --- |
| Page header | actions under the title | actions on the right while the title leaves room | the same |
| Filter bar | search takes the row, other filters wrap below | one row, plus "Sắp xếp theo" below 1024 px only | one row |
| Table | scrolls sideways inside its panel (`nzScroll`), the page does not | may still scroll: the column is narrower than on a 1023 px tablet | fits |
| Form | one column | two columns (from 640 px), panel at most `max-w-3xl` | the same width, left-aligned |
| Report panels | one column | one column | two columns (from 1280 px) |
| Dialog | full width less the margin | 28 rem to confirm, 32 rem for a form | the same |
| POS | not supported below 768 px (the frame says so) | touch layout | touch layout |

**Staff density and POS touch size are different things.** Staff controls are 36 px (32 px in a row or a small dialog
button); POS controls are 48 px, at least 44 px, 8 px apart, inside `vs-pos`. Do not make a staff control larger "for
touch" or use an `nz-button` on a POS screen. `/foundations` shows both.

**Motion.** None of your own. A button's spinner and the skeleton exist; they respect reduced motion. Never delay
something to show them.

## Data states

`vs-query-state` shows the first load, a refresh, outdated data, the failure and the refusal of a load. The rest is the
screen's.

| State | When | Show | Vietnamese example | Do not |
| --- | --- | --- | --- | --- |
| First load | no data yet | the page's own headings and controls at once, with placeholders of the content's shape (`[loading]`), or the skeleton with the table's number of columns (`[skeleton]`) | "Đang tải…" for screen readers | a spinner over an empty page |
| Refresh | data on screen, a new answer on its way for the same question | the data stays; `vs-query-state` says so at its edge after 300 ms | "Đang cập nhật…" | the skeleton again |
| Outdated | that answer did not come | the data stays under a notice with a retry; `[currentOnly]` shows the error instead where old data would decide about money, orders or stock | "Chưa cập nhật được. Dữ liệu đang hiện là của lần tải trước và có thể đã cũ." · "Thử lại" | old data without a word |
| Submitting | a command was sent | the button is busy (`[nzLoading]`) and keeps its verb; a second submit is refused | "Tạo sản phẩm" | a changed label, an early success message |
| Empty | no record exists, no filter set | `vs-empty-state`, with the first step if the user may take it | "Chưa có sản phẩm nào" · "Thêm sản phẩm đầu tiên để bắt đầu." | the no-match text |
| No match | records may exist, the filters exclude all | `vs-empty-state` with a reset; the filter bar stays | "Không có sản phẩm phù hợp với bộ lọc" · "Xóa bộ lọc" | "Chưa có…", which is untrue here |
| Retry | the load failed | `vs-error-state` through `vs-query-state`; the filters stay | "Không thể tải dữ liệu" · "Thử lại" | an empty table |
| Save failed | the command failed | `vs-error-alert` above the fields, the input kept; for a changed record `vs-changed-elsewhere-alert` offers a reload | "Đã có sản phẩm cùng tên." | a message that disappears |
| Denied | the server or the guard refused | `vs-permission-denied-state` with the permission in words; hide the actions the user may not take | "Không có quyền truy cập" · "Quyền cần có: Xem sản phẩm." | "Thử lại", a permission code |
| Session expired | `UNAUTHENTICATED` | nothing in the screen: the session code goes to the sign-in page, which shows `vs-session-expired-banner` | "Phiên làm việc đã hết hạn" | a dialog of your own |

A changed filter, order, branch or date is a new question: the old answer goes at once. A cursor list
(`injectCursorPages`) keeps its headers, toolbar and footer around placeholder rows; other content gives way to its
placeholder. Data read in another session or with other permissions is never shown.

## Checklist for a new screen

- [ ] The pull request names the reference it extends, or says why none fits.
- [ ] Title, actions, spacing roles, labels and units follow [Anatomy](#anatomy); no new size, colour or motion.
- [ ] NG-ZORRO is used directly; nothing in `shared/ui` was copied or wrapped.
- [ ] First load, empty, no match, retry, denied, submitting and save failed were each seen once.
- [ ] The skeleton has as many columns as the table, for a user with and without the row actions.
- [ ] Filters and order are in the address; Back and a reload keep them.
- [ ] Used with the keyboard only: order, visible focus, `Escape`, focus returned.
- [ ] Looked at with long Vietnamese names at 390, 1024 and 1363 px (POS: 768 and 1363 px): the page never scrolls sideways.
- [ ] Every destructive action is confirmed, and every command survives a double click and a retry.

## Layout checks

`apps/web/e2e/visual` opens the gallery's static build in Chromium: invented data, a clock that stands still, the
application's own fonts loaded first, reduced motion, 390, 1024 and 1363 px (and 1279 and 1280 px for the leads). A
request to any other address fails the test. It runs in the `web` job of CI and takes no stack.

1. **Layout rules, on every example.** No text is cut off or runs out of its control, no two controls overlap, nothing
   leaves the screen unless it can be scrolled to, and POS controls are at least 44 px. The title and the filters stay
   where they are while the rows of a list change, a dialog does not move the page behind it, and the POS sheet stays in
   place while an item is counted. Every animation name in the stylesheets has its keyframes. These run on every system.
2. **Approved pictures, of seven regions.** The 15 files in `apps/web/e2e/visual/baselines` show what the rules cannot
   describe: colors, borders, the focus ring. Each has its own tolerance, with its reason, in `visual.spec.ts`. They come
   from the Linux browser of CI, so Windows and macOS do not compare with them. On a Linux distribution Playwright has
   no profile for (Arch, CachyOS), `task test:visual` compares them in the pinned Playwright container
   ([container runtimes](../infrastructure/container-runtime.md#layout-checks)).

What needs the running application is checked on the candidate stack (`task test:e2e`): loading in
`loading-layout.spec.ts` (#117), moving between pages in `route-feedback.spec.ts` (#116), and what stays while data loads
again in `refetch-context.spec.ts` (#118).

```
task test:visual                                                         # builds the gallery, gets the browser, checks
task test:visual -- -g leads                                             # some of them
bun run --filter @vietstar/web test:visual --update-snapshots=all        # before a change, on Windows or macOS: takes
                                                                         # pictures of your own (local-baselines/, ignored
                                                                         # by Git) that later runs compare with
```

**A new check.** Add an entry to `EXAMPLES` in `visual.spec.ts`. Give it a picture only when a rule cannot say what must
not change; choose the smallest region.

**Changing an approved picture.** A missing or a different picture fails CI; no run accepts one by itself.

1. Open the failed run of the `web` job. The artifact `layout-pictures-<run>-<attempt>` holds the expected, the actual and
   the difference of each picture, and every new picture under its final name in `candidates/`.
2. `gh run download <run> -p 'layout-pictures-*' -D <empty folder>`, then look at every file in `candidates/`.
3. Only if the difference is intended: copy those files to `apps/web/e2e/visual/baselines/` and commit them on their own.
4. In the pull request, name each file with what looks different and why. The reviewer compares the old and the new one.

Delete the picture of an example you remove. Do not raise a tolerance to make a run pass: the browser and the fonts are
pinned, so a difference has a cause.

## Measuring navigation

`bun run --filter @vietstar/web measure:navigation` (after `bun run build:web`) opens the built staff application on
invented answers and prints a table. It is a report and never fails on a number: the times depend on the machine and
still have to show that they repeat. `MEASURE_BUILD` names the `dist/web/browser` of another checkout, so the same script
measures two versions; `MEASURE_RUNS` is the number of runs of each case.

Before is `main` at `739195f`, after is the branch with #115 to #118; 25/12/2026, 11 runs of each case, medians, first
feedback with its range. Laptop, i5-12500H, Windows 11, headless Chromium 160 at 1363 × 768, 60 frames a second. Every
answer comes from the test itself, so the times contain no network and no server; one frame is 17 ms.

The page height jumps were measured again on 25/12/2026, 3 runs of each case: until then the script compared the first
frame of a page with the last one of the page that was left, when no placeholder was drawn between them. The report has
a third value, with the height reserved for its lists.

| Page | Case | Click to first feedback, ms | Click to usable content, ms | Title and filters moved, px | Page height jumps, px |
| --- | --- | --- | --- | --- | --- |
| Doanh thu trong ngày | cached route, answer at once | 14 (13–15) → 15 (14–16) | 33 → 39 | 0 → 0 | 0 → 72 → 16 |
| Doanh thu trong ngày | code 500 ms late | 1044 (1036–1060) → 31 (30–33) | 1085 → 1094 | 0 → 0 | 256 → 72 → 16 |
| Doanh thu trong ngày | code 500 ms late, reduced motion | 1041 (1037–1060) → 31 (29–32) | 1083 → 1099 | 0 → 4 | 256 → 72 → 16 |
| Doanh thu trong ngày | each answer 500 ms late | 15 (14–16) → 15 (14–16) | 1082 → 1089 | 0 → 0 | 256 → 72 → 16 |
| Doanh thu trong ngày | answer fails | 14 (13–15) → 14 (12–15) | 32 → 32 | 0 → 0 | 0 → 328 → 276 |
| Doanh thu trong ngày | retry, answer 500 ms late | 32 (30–33) → 31 (30–32) | 554 → 563 | 0 → 0 | 256 → 72 → 16 |
| Khách để lại số | cached route, answer at once | 15 (14–16) → 14 (13–16) | 34 → 34 | 0 → 0 | 0 → 0 |
| Khách để lại số | code 500 ms late | 1036 (1033–1074) → 31 (30–32) | 1066 → 1076 | 0 → 0 | 0 → 0 |
| Khách để lại số | code 500 ms late, reduced motion | 1068 (1032–1074) → 31 (30–33) | 1070 → 1077 | 0 → 0 | 0 → 0 |
| Khách để lại số | each answer 500 ms late | 14 (13–16) → 15 (12–16) | 554 → 566 | 0 → 0 | 0 → 0 |
| Khách để lại số | answer fails | 15 (13–16) → 14 (11–16) | 32 → 33 | 0 → 0 | 0 → 0 |
| Khách để lại số | retry, answer 500 ms late | 32 (30–33) → 31 (30–33) | 553 → 554 | 0 → 0 | 0 → 0 |
| Khách để lại số | other filter, answer 500 ms late | 11 (8–18) → 11 (9–16) | 545 → 543 | 0 → 0 | 0 → 0 |
| Khách để lại số | same list again after a save, answer 500 ms late | 544 (4–550) → 312 (5–323) | 544 → 547 | 0 → 0 | 0 → 0 |

What it says, and what it does not:

- With slow code, the first sign that the click counted comes after 31 ms instead of a second. Here "500 ms late" adds
  up to a second because the page's code loads in two steps, one after the other.
- Nothing became faster to use: the content is ready at the same time, give or take a frame or two.
- The report's placeholder has the report's height but for 16 px at the end of the page, where the hour a shift opened
  takes a second line at this width. "Hiện tại" keeps its place for up to four transactions in each list of the day;
  more of them, which nobody can know in advance, still move it down.
- When the answer fails, the message is shorter than the placeholder it replaces, and nothing stands below it.
- The title and the filters did not go away in any case, before or after. They moved by 4 px in one case (reduced
  motion, code late), when a font arrived.
- After a save, the same list is asked for again: "Đang cập nhật…" shows after 300 ms by design. Some runs also caught
  the row being saved, hence the wide range.

## Inventory

State of 2026-12-25, read from the code. "Differs" lists what a screen does unlike its reference. It is a record, not a
to-do list: fix an entry when you work on that screen, and delete it here. Paths are under
`apps/web/src/app/features/` unless they start with `apps/` or `shared/`.

### Staff lists

Reference `/staff-list`. Shared: `vs-page-header`, `vs-list-status`, `th[vsSort]`, `vs-query-state`, `nz-table`,
`vs-detail-link`, `vs-cursor-footer`, `vs-empty-state`. Tokens: `control` 36 px, `surface-subtle` table header.

| Screen | Differs |
| --- | --- |
| `catalog/products/products-admin-page.ts` | closest to the reference; the price column is left-aligned |
| `identity/users/users-page.ts` | one text for empty and no match ("Không tìm thấy người dùng nào.") |
| `identity/roles/roles-page.ts` | filters apply while typing, in a `div role="search"`; list sent whole |
| `identity/audit/audit-page.ts`, `operations/audit/operations-audit-page.ts` | filters in `vs-audit-filters`; the first sets `nzScroll` |
| `identity/sessions/sessions-page.ts` | skeleton of 5 columns, table of 6 (the action column) |
| `catalog/leads/leads-page.ts`, `lead-row.ts` | shown in `/leads`; stacked cards below 1280 px; 44 px targets on a staff screen (`min-h-11`, `h-11`) |
| `operations/branches/branches-page.ts` | no filter bar and no footer: the list is short and sent whole (deliberate) |
| `operations/branches/branch-menu-items.ts` | skeleton of 5, table of 4 |
| `operations/ingredients/ingredients-page.ts` | no filter bar, only the order; skeleton of 5, table of 6 for users who may manage |
| `operations/stock/stock-page.ts` | skeleton of 3, table of 4; a branch choice instead of a filter bar |
| `operations/stock/stock-movements.ts` | "Chưa có biến động kho" also when a filter excludes everything |
| `operations/recipes/recipes-page.ts`, `operations/menu/menu-page.ts` | tabs or groups of lists, each with its own state |
| `identity/users/user-access.ts` | grants: skeleton of 4, table of 5 when they can be revoked |

Common differences: most lists put `vs-query-state` outside the bordered block, so the frame appears only with the data
(the reference keeps it). A reset is offered only in `vs-list-status`, not in the no-match state. Only
`identity/audit/audit-page.ts` and `operations/figures/figure-table.ts` set `nzScroll`.

### Detail pages and forms

Reference `/staff-form`, `/staff-detail/p-01`. Shared: `vs-panel`, `vs-form-field`, `vs-error-alert`,
`vs-changed-elsewhere-alert`, `core/forms/idempotency.ts`. Tokens: `control` 36 px, `border-strong`, `surface-subtle` action row.

| Screen | Differs |
| --- | --- |
| `operations/branches/branch-create-page.ts`, `identity/users/user-create-page.ts`, `operations/menu/menu-item-create-page.ts` | none: the pattern of the reference |
| `catalog/products/product-form.ts`, `product-create-page.ts` | `max-w-4xl`; actions on the left, outside the panel; "Hủy" as text; the button's label changes while it submits |
| `catalog/site-contact/site-contact-page.ts` | "Lưu" on the left inside the body, "Đang lưu…" while it submits |
| `identity/users/user-profile.ts` | action row without `surface-subtle`; only "Lưu", disabled until something changed; beside a 380 px column |
| `operations/branches/branch-settings.ts` | only "Lưu thay đổi", no "Hủy" (editing in place) |
| `identity/roles/role-editor-page.ts` | actions outside the panels; sections of one third and two thirds |
| `operations/stock/stock-receive-page.ts`, `operations/ingredients/ingredient-form-dialog.ts` | `ngModel` with hand-made errors instead of Signal Forms |
| `operations/recipes/recipe-editor-page.ts` | a line editor (deliberate); its publish form follows the pattern |

Common difference: on submit, no form moves the focus to the first invalid field; the messages are announced
(`role="alert"`).

### Dashboards and reports

Reference `/report`. Shared: `vs-panel`, `vs-query-state`, `day-range.ts`. Tokens: `text-headline-lg` for the day's totals,
`text-headline-md` for the current ones, `tabular-nums`.

| Screen | Differs |
| --- | --- |
| `operations/figures/figures-page.ts` | the reference; it waits in its own layout (`figure-report.ts`) |
| `shell/dashboard-page.ts` | no figures by design (DESIGN.md "Content and data"): links and system status; its refresh icon turns while the data stays |

### Dialogs

Shared: `shared/ui/confirm-dialog.ts` (28 rem, 32 px buttons, `alertdialog`), `shared/ui/dialog.ts` (32 rem, 36 px
buttons). Token: `dialog` padding.

| Use | Where | Differs |
| --- | --- | --- |
| Confirmation | leads, products and photos, roles, sessions, user access and status, branch menu, settings and tables, ingredient status, recipe branches | none |
| Short form | `operations/branches/branch-tables.ts`, `operations/menu/branch-price-dialog.ts`, `category-dialog.ts` | none |
| Wide form | `operations/ingredients/ingredient-form-dialog.ts`, `ingredient-pack-units-dialog.ts` | 40 rem |
| POS | `pos/add-item-dialog.ts` (36 rem), `cash-dialog.ts` (34 rem) | the `vs-pos` scope: 48 px controls |

### POS

Reference `/pos-sheet`; DESIGN.md "POS screens". Shared: `vs-dialog` with `scope="vs-pos"`, `vs-button`, `vs-pos-tag`,
`vs-query-state`. Tokens: `reading-control`, `pos-gap`, `pos-tile`, `pos-key`.

| Screen | Differs |
| --- | --- |
| `pos/order-screen.ts`, `order-panel.ts` | none; the size buttons in a tile are the small 44 px button, at least 5.5 rem wide |
| `pos/order-history-page.ts` | a list with "Trước" and "Sau", not `nz-table` and `vs-cursor-footer` (deliberate: their sizes are the staff scale) |
| `pos/preparation-page.ts` | cards that refresh themselves and keep the data on the screen |

### Public website

Reference `/public-card`; DESIGN.md "Public website". Shared: `vs-product-card`, `vs-query-state`, `vs-empty-state`. Tokens:
the `reading-*` scale in `vs-storefront`. No NG-ZORRO (checked by `check:bundle`), so controls are native
(`vs-native-input`, `vs-native-select`).

| Screen | Differs |
| --- | --- |
| `site/products-page.ts` | filter labels are visually hidden; "Xem thêm sản phẩm" instead of page buttons; the reset is in the no-match state |
| `site/lead-form.ts` | its own skeleton and error; the submit button is on the left (one action, no "Hủy") |

### Keycloak

Reference: the Keycloak preview. Shared: only the generated `tokens.css`; the classes (`.vs-field`, `.vs-input`, `.vs-btn`) are
in `apps/keycloak-theme/src/styles.css`, because the theme is a separate application without Tailwind or NG-ZORRO.

Differs, deliberately: one full-width submit button, no "Hủy", and field names, form actions and hidden inputs that
belong to Keycloak and never change. Its bar height (48 px) and page padding (16 px) are written as numbers.
