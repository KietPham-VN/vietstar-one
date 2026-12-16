# ADR 0010 — NG-ZORRO for the Angular app and a Keycloakify theme for sign-in

**Status** Accepted with ADR 0007 (cutover 2026-12-15; stack frozen in Phase 05.7).

## Decision

- **NG-ZORRO 22.2.1** (MIT) is the primary component library of the Angular 22 app, with selective imports
  per component so the public bundle does not pull in the whole library. CDK is used only where NG-ZORRO
  has no component. PrimeNG, Angular Material, Spartan, Taiga, TanStack Table and AG Grid are not used.
- **Tables** use `nz-table` with `nzFrontPagination=false` and a cursor footer. Keyset pagination is kept,
  with no offset paging. List filters are sent to the server; the order is the server's fixed keyset order, as in
  the legacy app (the contracts have no sort field). Only the short role and effective-permission lists, which
  arrive whole, are filtered in the browser.
- **One design-token source** (`packages/design-tokens`, CSS custom properties) feeds three consumers:
  - the Tailwind `@theme`;
  - the NG-ZORRO theme variables, generated and checked for sync;
  - the Keycloak theme.

  `DESIGN.md` stays the contract: fixed Light appearance, Vietnamese only, radius ≤ 8 px, no gradients,
  glassmorphism or decorative illustrations.
- **Sign-in pages** are a Keycloak theme built with **Keycloakify 11.16.4 and @keycloakify/angular 22.1.2**
  in `apps/keycloak-theme/`. It is packaged as a versioned JAR and baked into the Keycloak image
  (`/opt/keycloak/providers`, then `kc.sh build`).
  - It changes presentation only. Keycloak's flows, form actions, field names, hidden inputs and CSP stay
    unchanged, and Keycloak's code is not modified.
  - It covers the Vietnamese pages and the branded emails.
  - Tasks: `theme:dev`, `theme:build`, `theme:test`, `theme:preview`.
- The Angular app has no credential forms. `/login` hands off to `/api/auth/login`, and password changes use
  Keycloak's application-initiated action.

## Consequences

The NG-ZORRO coding rules join `AGENTS.md`. The bundle budget is unchanged (212,000 B gzip for the initial public
JavaScript, 184,596 B measured for all public routes); `scripts/check-bundle.ts` also fails if staff or NG-ZORRO code
reaches public JavaScript. NG-ZORRO's component styles are in the one global stylesheet (389 KB, 50 KB gzip), so
public pages download them too; the CSS has no budget yet. Splitting the staff styles out is open work.
