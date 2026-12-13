# ADR 0010 — NG-ZORRO for the Angular app and a Keycloakify theme for sign-in

**Status** Proposed in Phase 05.6.

## Decision

- **NG-ZORRO 22.2.1** (MIT) is the primary component library of the Angular 22 app, with selective imports
  per component so the public bundle does not pull in the whole library. CDK is used only where NG-ZORRO
  has no component. PrimeNG, Angular Material, Spartan, Taiga, TanStack Table and AG Grid are not used.
- **Tables** use `nz-table` with `nzFrontPagination=false` and a cursor footer. Keyset pagination is kept,
  with no offset paging. Sorting and filtering happen on the server.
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

The NG-ZORRO coding rules join `AGENTS.md`. The bundle budget is measured again, and any change to it is
reported rather than adjusted silently.
