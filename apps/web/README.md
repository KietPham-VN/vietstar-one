# @vietstar/web

The Vietstar One frontend: the public website (server-rendered, hydrated) and the
staff application (client-rendered, `noindex`), built with Angular 22 and
NG-ZORRO. It talks to the ASP.NET Core backend through `@vietstar/api-client`
(Connect over gRPC-Web). Sign-in is Keycloak behind the ASP.NET Core BFF; this
application never asks for a password.

## Versions

| Package | Version |
| --- | --- |
| Angular (core, common, router, forms, cdk, platform-*) | 22.3.3 |
| Angular CLI, `@angular/build`, `@angular/ssr` | 22.3.1 |
| TypeScript | 6.0.3 |
| NG-ZORRO (`ng-zorro-antd`, locale `vi_VN`) | 22.2.1 |
| `@lucide/angular` | 1.91.0 |
| Tailwind CSS | 4.3.5 |
| `@connectrpc/*` / `@bufbuild/protobuf` | 2.4.1 / 2.17.0 |
| angular-eslint / ESLint / typescript-eslint | 22.8.0 / 10.17.0 / 8.75.0 |
| Vitest (Angular unit-test builder, jsdom) | 5.1.2 |
| Playwright / axe | 1.66.0 / 4.14.1 |

Node 26.15.1 and Bun 1.4.5 come from mise. Bun installs packages (one
`bun.lock` at the repository root: `apps/web` is a workspace); Node runs the
Angular CLI, the SSR server and the scripts.

## Decisions

- **Zoneless.** `provideZonelessChangeDetection()`, signals everywhere,
  `OnPush`, signal inputs, the built-in control flow, lazy routes. No zone.js.
- **Signal Forms** (`@angular/forms/signals`, public API since 22.0) drive every
  submitted form: product, photo upload and captions, site contact, role editor,
  user creation, user profile, role assignment and permission grant. Schema
  rules (`validate`, `maxLength`, `applyEach`, `disabled`/`readonly` with
  `{ when }`), `submit()` (which also refuses a second submit while one runs)
  and `[formField]`; errors show once a field is touched or the form submitted
  (`shownError`), server errors in `vs-error-alert`. Evidence that they drive
  NG-ZORRO controls both ways, including the disabled state:
  `src/app/shared/ui/signal-forms-zorro.spec.ts`. A file input has no
  `[formField]`: the upload sets the file field from its change event. List
  filters and page-size pickers are single `[ngModel]` bindings, not forms.
  (Audit finding WEB-04.)
- **NG-ZORRO is the only component library**, themed through Less only
  (`@vietstar/design-tokens` generates `ng-zorro.less`; no deep selectors). The
  Angular CDK and native controls are used only where NG-ZORRO 22.2.1's
  component would lose accessibility (checked in its `fesm2022` templates):
  - the confirmation dialog (`role="alertdialog"`; NG-ZORRO's modal is always
    `dialog`) and the quick search overlay;
  - the user menu (CdkMenu): `nz-menu`/`nz-dropdown` render no `menu` or
    `menuitem` roles and no arrow-key movement (DESIGN.md requires both);
  - the navigation drawer (CDK Dialog): `nz-drawer` renders no `dialog` role,
    `aria-modal` or name, and traps focus before its lazy content exists;
  - the selects of the staff forms (native `select.vs-native-select`):
    `nz-select` renders no `combobox`/`listbox`/`option` semantics. The
    cursor footer's page-size picker is an `nz-select`.
  Buttons in staff screens are `nz-button`. The `vs-*` CSS primitives of
  `src/styles/app.css` (buttons, spinner, skeleton) serve the public pages,
  which load no NG-ZORRO, and the shared states that render there; the
  sidebar drawer's close button keeps them for the dark sidebar colours.
  (Audit finding WEB-02.)
- **The public website does not load NG-ZORRO or staff code.** `provideZorro()`
  is a route provider of `staff.routes.ts`; `check:bundle` fails the build if a
  public page's closure contains `ng-zorro-antd`, `@ant-design` or staff
  features.
- **Shared UI lives in `src/app/shared/ui`**: only the application-specific
  pieces (page header, the five states, cursor footer, confirm dialog, form
  field frame, permission-aware rendering). NG-ZORRO components are used
  directly, never wrapped one by one.
- **Data loading** (`core/query`): each page loads through Angular `resource()`
  (`injectQuery`), which cancels a superseded or abandoned request, discards
  stale responses and keeps server rendering waiting (pending tasks). Around it:
  per-service and per-method invalidation that keeps the shown data until the
  new response arrives, `clear()` at the end of a session, retries of transient
  failures, TransferState for public responses (used once during hydration), and
  keyset pagination over a stack of loaded pages (`injectCursorPages`). There is
  no response cache; data shared on one screen comes from one provider (the
  website's contact details, `SiteContact`). (Audit finding WEB-01.)
- **Session and route guards** (`core/session`): `requireSession` (`canMatch`
  on the staff shell) loads the current user (`CurrentUser`, which also yields
  the CSRF token after a reload) before any staff page or its code. Without a
  session it sends the user to `/login` with a same-origin return address;
  when the server cannot be reached the shell shows the error with a retry.
  `requirePermission` on each page lets a page whose permission is missing
  fall through to the permission-denied page at the same address, and a change
  of permissions (an access change invalidates `AuthService`) runs the guards
  again. The guards are UX only: the server authorizes every call. Sign-out and
  expiry share `endLocalSession()`; other tabs learn of either through a
  BroadcastChannel, activity is shared through the storage event, and the
  session's idle and absolute deadlines are checked against the server. (Audit findings WEB-05, WEB-06.)
- **Formatter: Oxfmt** (the standalone `oxfmt` package, root `.oxfmtrc.json`;
  the Keycloak theme has a nested config with the same style).
  Evaluated against Prettier 3.10.2 on all 136 files of this application: both
  flagged the same 55 files, both are idempotent, and they produce identical
  output for every control-flow block (`@if`/`@else if`/`@for … @empty`/`@defer`/
  `@switch`/`@let`, inline and external templates). They differ in 8 files on
  inline-element whitespace (Prettier also splits `{{ label() }}` over three
  lines). Oxfmt ran in about 0.35 s against about 4 s. The root
  `bun run fmt:check` covers this folder and the theme, so there is one
  formatter; Vite+ and its `vite` override are no longer installed.
- **One token source**: `packages/design-tokens/tokens.json` generates the CSS
  variables, the Tailwind theme and the NG-ZORRO Less variables; its test keeps
  them in sync and enforces radii of 8 px or less, flat colors and the brand
  palette.

## Folders

```
src/app/
  core/       transport, data loading, session and guards, SEO, routing, forms helpers (no features)
  shared/ui/  application-specific UI (no features, no API client)
  features/   site, auth, shell, identity, catalog, errors (each exports index.ts)
  staff.routes.ts   staff routes and their NG-ZORRO providers
src/server.ts      Express + AngularNodeAppEngine (SSR), /healthz
src/testing/       component-test harness (real routes over an in-memory backend)
src/testing/gallery/  reference gallery and starters (docs/design/screen-patterns.md); never in the application's build
e2e/               Playwright specs (Keycloak sign-in) and configs
scripts/           SSR smoke test, bundle budget, public e2e stack
```

## Scripts

| Command | What it does |
| --- | --- |
| `bun run dev` | `ng serve` (proxy in `proxy.conf.mjs`) |
| `bun run gallery` | the reference gallery on port 4300: real components, synthetic data, no backend |
| `bun run gallery:build` | the same as static files in `dist/gallery/browser` |
| `bun run build` | production build with SSR; writes `dist/web/browser-stats.json` |
| `bun run check:bundle` | initial JS ≤ 212,000 B gzip; public pages free of NG-ZORRO and staff code; nothing from `src/testing` in any file |
| `bun run smoke:ssr` | starts the built server against a stub catalog and checks status codes, SEO head, 404/503, cookies never forwarded, `/healthz` |
| `bun run test` | unit and component tests (Vitest through `ng test`) |
| `bun run lint` | ESLint, zero warnings |
| `bun run typecheck` | `tsc` over the app, spec and e2e/scripts projects |
| `bun run fmt` / `fmt:check` | Oxfmt |
| `bun run test:e2e:public` | public `@website` specs against the built server and a stub catalog (needs `bun run build`) |
| `bun run test:visual` | layout rules and approved pictures of the gallery (needs `bun run gallery:build`; `docs/design/screen-patterns.md`, "Layout checks") |
| `bun run measure:navigation` | times and shifts of navigation on synthetic answers, as a report (needs `bun run build`) |
| `bun run test:e2e` | every spec against a running stack (BFF, Keycloak, API, Mailpit) |

Template type checking (strict templates) runs in the build; for a quick check
without building: `node node_modules/@angular/compiler-cli/bundles/src/bin/ngc.js -p tsconfig.app.json --noEmit`.

The server bundle is self-contained (`@angular/ssr` bundles server
dependencies): `dist/web` runs with `node server/server.mjs` and no
`node_modules`. Environment: `PORT` (default 4000), `VIETSTAR_API_INTERNAL_URL`
(the API for server rendering; cookies are never forwarded),
`VIETSTAR_PUBLIC_URL` (canonical addresses), `VIETSTAR_ALLOWED_HOSTS`
(comma-separated extra host names). Built fonts are served from `/fonts/`
because `/media/*` belongs to the API behind Caddy.

## Lint rules

`eslint.config.js`: typescript-eslint `strictTypeChecked` and
`stylisticTypeChecked`, angular-eslint TypeScript, template and template
accessibility rules, and import boundaries through `no-restricted-imports`:

- `core/` never imports `features/`; `shared/` imports neither `features/` nor
  `@vietstar/api-client`;
- a feature reaches another only through its `index.ts`;
- Angular Material, PrimeNG, Taiga UI, Spartan, TanStack Table, AG Grid and NgRx
  are banned.

No rule is disabled. Options set on rules (tuning, not exemptions):

- `restrict-template-expressions: { allowNumber: true }`: bigints still need an
  explicit `toString()`;
- `prefer-nullish-coalescing: { ignorePrimitives: { string, boolean } }`: `||`
  deliberately treats an empty string as missing;
- `no-extraneous-class: { allowWithDecorator: true }`: Angular classes carry their
  behaviour in decorators;
- `template/label-has-associated-control` also accepts `label[nz-checkbox]`,
  which renders its own `<input>` inside the label.

## Tests ported from the React application

The React application (`apps/web` at `213da57`) was removed after the migration.

Of the 135 legacy unit tests, 117 are ported where the behaviour still exists
(component tests run through the real routes in `src/testing/render-app.ts`),
and 6 tests are new (Signal Forms with NG-ZORRO, table captions, JSON-LD
escaping, the public-only transport guard, TransferState hydration, the root
component). The native-select styling test is ported as a browser check
(`e2e/native-select.spec.ts`), since the styling is a CSS utility. Dropped,
because the behaviour no longer exists here:

| Legacy test | Tests | Reason |
| --- | --- | --- |
| `pages/public/login-page.test.tsx` | 9 | credential form: sign-in is on Keycloak |
| `lib/transport.test.ts` ChangePassword token rotation | 1 | ChangePassword is never called (Keycloak) |
| `components/route-error.test.tsx` route error component, root error boundary, reload button | 4 | Angular has no render error boundaries; pages show their own error states and a stale lazy chunk reloads once automatically (`core/routing/chunk-reload.spec.ts` ports the two chunk tests) |

Playwright: the `213da57:apps/web/e2e` specs are copied and adapted to Keycloak
(`signIn(page, user, password)` fills `#username`, `#password`, `#kc-login`;
first passwords are set through Keycloak's action email from Mailpit).
`password-reset.spec.ts` is kept in spirit as `password-reset.spec.ts`: the
reset runs through Keycloak's form and email, and the old sessions still end. The
`@website` specs run with `test:e2e:public`; the staff specs need the full
stack and are type-checked by `bun run typecheck`.

`task test:e2e` runs every spec against the candidate stack (`task candidate:*`,
see `docs/deployment/candidate.md`); CI does the same in its `web-e2e` job. The
E2E administrator is created with a temporary password: `e2e/auth.setup.ts`
completes Keycloak's required password update with the same password.
