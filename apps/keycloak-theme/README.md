# Vietstar One Keycloak theme

The Keycloak login theme and email theme for Vietstar One. It is built with
[Keycloakify](https://www.keycloakify.dev) 11.16.4 and @keycloakify/angular 22.1.2
(Angular 22.3, TypeScript 6.0), and packaged as one provider JAR. Both themes are
named `vietstar`.

The theme changes how pages look, not how they work. Keycloak's flows, form
actions, field names (`username`, `password`, `password-new`,
`password-confirm`, `otp`, `totp`, …), hidden inputs, `kc-*` ids and session
codes are unchanged. `#username`, `#password` and `#kc-login` keep working for
the end-to-end tests. The theme makes no API calls and holds no ERP logic.

## Tasks

| Task                       | What it does                                                                                                                                                                        |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `task theme:install`       | Installs the locked dependencies (`bun.lock` in this directory)                                                                                                                     |
| `task theme:dev`           | Serves mock pages on <http://127.0.0.1:4210>. Example: `?page=login.ftl&variant=invalid` (variants are listed in `src/login/mocks.ts`)                                              |
| `task theme:test`          | Runs ESLint (Angular template accessibility rules), the Oxfmt check, `tsc`, the unit tests and the token contrast test                                                           |
| `task theme:build`         | Builds `dist_keycloak/vietstar-keycloak-theme-<package.json version>.jar`. Needs Java and Maven: `mise install`                                                                     |
| `task theme:preview`       | Starts a disposable Keycloak 26.8.2 on `127.0.0.1:28180` with the JAR and a synthetic realm. Add `-- --optimized` to run `kc.sh build` in a throwaway image and `start --optimized` |
| `task theme:preview:smoke` | Checks the running preview in headless Chromium and refreshes `docs/screenshots/`                                                                                                   |
| `task theme:preview:stop`  | Removes the preview container, the optimized image and the synthetic credentials                                                                                                    |

### What the tests check

- **Unit tests** (`src/login/*.spec.ts`, Angular unit-test builder with Vitest
  and jsdom) render every mock page through the real template. They check:
  - the Vietnamese title, with no English default message visible;
  - axe-core WCAG 2.1 A/AA rules (contrast is skipped because jsdom has no
    layout);
  - each form's action, field names and Keycloak ids;
  - error messages linked with `aria-describedby`;
  - the lockout and disabled-account messages;
  - the password toggle;
  - the bundle: all 470 Keycloakify keys translated, with placeholders intact.
- **Contrast test** (`scripts/contrast.test.mjs`): every text and background
  token pair meets 4.5:1.
- **Preload test** (`scripts/preload.test.mjs`): which chunks get a
  `modulepreload` link, and that a renamed module fails the build.
- **Preview smoke** (`scripts/keycloak-smoke.mjs`) runs against real Keycloak
  in Chromium, with the browser set to `en-US` and a dark colour preference.
  It covers:
  - the server-rendered HTML: `lang="vi"` and locale `vi`;
  - Vietnamese labels and ids on the login, invalid-credentials,
    disabled-account, reset-password and required update-password pages;
  - axe including contrast;
  - no requests to any host other than the loopback preview, and no console
    errors.

### Preview

`task theme:preview` generates random synthetic credentials on every run and
writes them to `.preview/credentials.json` (owner-only and git-ignored). Docker
receives them through a temporary env file that is deleted once the container
starts. They are never printed.

The preview container:

- is named `vs-theme-preview`;
- carries the label `io.vietstar-one.purpose=migration-tests`;
- listens on loopback only (`127.0.0.1:28180`; set `THEME_PREVIEW_PORT` to change it);
- has a 1.5 GB memory limit and a heap of `-XX:MaxRAMPercentage=40`.

The realm `vietstar-preview` has three users:

- `nhanvien01`: active;
- `doimatkhau01`: must update their password;
- `vohieu01`: disabled.

Stop it with `task theme:preview:stop`, or `docker rm -f vs-theme-preview`.

## Realm settings the theme needs

The client always shows Vietnamese. Keycloak renders server-side messages, such
as login errors and email text, in the locale the realm resolves, so the realm
must set:

```json
{
  "loginTheme": "vietstar",
  "emailTheme": "vietstar",
  "internationalizationEnabled": true,
  "supportedLocales": ["vi"],
  "defaultLocale": "vi"
}
```

The realm itself belongs to `infra/keycloak/realm/` and is not part of this
directory.

## Layout

- `src/login/template/`: page frame with the top bar, card, title, alerts and
  the "try another way" form. The split card with the image is used for the
  login pages only.
- `src/login/pages/`: Vietstar markup for these pages:
  - login, login-reset-password, login-update-password, login-verify-email;
  - info, error, login-page-expired, logout-confirm, frontchannel-logout;
  - login-otp, login-config-totp, select-authenticator;
  - terms.

  These pages follow Keycloak 26.8's base templates.

- Other pages use Keycloakify's default components, styled through the class map
  in `src/login/classes.ts`. These include webauthn-authenticate,
  webauthn-register and login-update-profile.
- `src/login/i18n/messages_vi.ts`: full Vietnamese bundle. It starts from
  Keycloak 26.8.2's `messages_vi.properties` and adapts it to the application's
  wording. `src/login/i18n.ts` adds the theme's own keys and the 70 keys that
  Keycloak's server-only templates use. Keycloakify writes both into the theme's
  `messages_vi.properties`.
- `src/email/`: native FreeMarker email theme (`parent=base`, `locales=vi`).
  - `html/template.ftl` is a plain one-column branded layout with inline token
    colours and no images or remote resources.
  - `messages/messages_vi.properties` covers every key of Keycloak 26.8.2's
    email bundle: verify email, password reset, required actions, email update,
    lockout notices and event notifications. Text emails use Keycloak's base
    text templates with these messages.
- Design tokens: `src/styles.css` imports the shared, generated
  `packages/design-tokens/generated/tokens.css` (the same source as the web
  app and NG-ZORRO); the image build copies only that file next to the theme.

## Decisions

- **Keycloakify Angular, not the FreeMarker fallback.** It builds and renders
  on Keycloak 26.8.2 in both `start-dev` and an optimized `kc.sh build` image.
  `keycloakVersionTargets` builds only the Keycloak 26 JAR.
- **Native controls instead of NG-ZORRO.** The pages need only inputs,
  checkboxes, radios and buttons. Native elements styled with the tokens keep
  the initial bundle at about 194 KB, and Keycloakify's default pages can share
  the same classes.
- **Fixed light appearance.** `darkMode=false` is set in `theme.properties`, and
  the stylesheet and the page declare `color-scheme: light`.
- **Bundled fonts.** Be Vietnam Pro and Source Code Pro come from `@fontsource`,
  limited to the Latin, Latin Extended and Vietnamese subsets. The page makes no
  font or CDN requests.
- **Module preload hints for the sign-in page.** The theme starts through
  dynamic imports, so the browser would fetch its chunks one level at a time.
  `scripts/build-theme.mjs` reads the import graph of the Angular build and
  adds a `modulepreload` link for each chunk the sign-in page needs
  (`scripts/preload.mjs`; other pages get the same links and use most of them).
  The links are resource hints only: nothing about the flow or the form changes.
- **CSP left as Keycloak sets it.** There are no inline event handlers. Critical
  CSS inlining is off because it adds `onload` handlers.
- **Standalone package, outside the Bun workspace.**
  - A separate `bun.lock` keeps the Angular toolchain out of the root lockfile.
    (It was first needed because the root replaced `vite` with
    `vite-plus-core`; that override is gone, so joining the workspace is
    possible.)
  - Oxfmt formats it with the same style as the app: its own
    `.oxfmtrc.json` (same options, theme-specific ignores) is picked up by the
    root `bun run fmt:check` and by `bun run format:check` here. ESLint is its
    own.
- **`scripts/update-kc-gen.mjs`.** On Windows, Keycloakify looks for its Angular
  generator as an extension-less `.cmd` file. Bun's `.exe` shims hide it, and
  Keycloakify then falls back to the React generator. The script adds the
  missing shim and fails if `src/kc.gen.tsx` appears.
