# W5 — Keycloak step-up authentication (DISC-03)

**Status** Discovery result, 2026-12-18. Basis of [proposed ADR 0017](../adr/0017-step-up-authentication.md).

**What was done** A throwaway test, in a separate worktree that is never merged, started the repository's own disposable Keycloak container (the harness of `task test:security`), imported a modified in-memory copy of the realm file, and drove the authorization-code flow as a relying party. Three tests, all passing, 1 min 34 s. Image: `quay.io/keycloak/keycloak:26.8.2`, the version the repository pins. **No live Keycloak, account, credential or authentication flow was touched**: not DEV, not DEMO, not `infra/keycloak/realm/vietstar.json`. The container was removed afterwards. The test source and its raw observation logs are kept in [`spike-step-up/`](spike-step-up) as text files for reference; they are not part of any build.

## 1. Verified in the repository

| Fact | Where |
| --- | --- |
| The BFF signs in with the ASP.NET Core OpenID Connect handler: code flow, PKCE, scope `openid`; no `prompt`, `max_age` or `acr_values` is ever sent | `src/Vietstar.Server/Identity/IdentityServer.cs:52-109` |
| One extra authorization parameter is already forwarded the same way a step-up would be (`kc_action` for changing the password) | `AuthEndpoints.cs:84-94`; `IdentityServer.cs:98-101` |
| The authorization request is pushed server to server (PAR); the browser sees only `client_id` and `request_uri`, so a user cannot alter its parameters | `tests/Vietstar.Identity.Tests/OidcTests.cs:425-430` |
| Nothing reads `acr`, `amr` or `auth_time`; the session tables have no column for a step-up | search of `src`; `IdentityRows.cs:68-111` |
| Return addresses are validated on the way in and again on the callback | `src/Vietstar.Server/Identity/ReturnUrl.cs`; `OidcCallback.cs:71` |
| The realm file defines no authentication flows, required actions or OTP policy; the client has the `acr` default scope and no level mapping | `infra/keycloak/realm/vietstar.json:54-98` |
| The sign-in theme already has Vietstar pages for the one-time code and for enrolling an authenticator | `apps/keycloak-theme/src/login/KcPage.ts:33-36` |
| The session refresher replaces the stored ID token on refresh and does not inspect its claims | `src/Vietstar.Server/Identity/OidcSessionRefresher.cs:100` |
| ADR 0009: "No token claims are trusted for authorization"; the threat model: "No MFA is required yet" | `docs/adr/0009-keycloak-identity-provider-bff.md:15-16`; `docs/security/identity-threat-model.md:109` |

## 2. Observed on Keycloak 26.8.2

Configuration under test: the browser flow of Keycloak's documentation, two conditional sub-flows with "Condition - Level of Authentication" (level 1: password; level 2: one-time code), and the client mapping `pwd` → 1, `mfa` → 2. `amr` was absent from every token.

| # | Request | What the user was asked | ID token |
| --- | --- | --- | --- |
| a | Ordinary sign-in | Password only | `acr=pwd` |
| b | Same session, `acr_values=mfa` | **One-time code only** | `acr=mfa`; `auth_time` moved to that moment; same `sid` |
| b | Same, requested as an essential claim | One-time code only | `acr=mfa` |
| c | `acr_values=mfa` again, level-2 Max Age 36000 | Nothing | `acr=mfa`; `auth_time` unchanged |
| c | Level-2 Max Age 0 | **The code, every time** | `acr=mfa`; new `auth_time` |
| c | Max Age 0, ordinary request right after a code | Nothing | `acr=pwd`, with `auth_time` = the code's time |
| c | Max Age 5, `acr_values=mfa` 7 s later | The code | `acr=mfa` |
| d | `acr_values=mfa` with `max_age=1`, or with `prompt=login` | **Password, then the code** | `acr=mfa`; `auth_time` = now |
| d | `prompt=login` without `acr_values`, in a stepped-up session | Password only | `acr=pwd`; `auth_time` = now. A following `acr_values=mfa` then returned `acr=mfa` silently with that `auth_time`, at which no code had been entered |
| e | A user without an authenticator, `acr_values=mfa` | Keycloak's enrolment page | Nothing reaches the application until enrolment is done |
| f | A wrong code | The code form again, with an error | **Nothing reaches the application**: no code, no error redirect. The sign-in session stays usable at `pwd` |
| g | All claims after a step-up | — | **No claim states when the second factor was performed** |

Further observations:

- `acr_values=pwd` in a stepped-up session returns `acr=pwd`. An unmapped value is ignored silently when voluntary, and produces a Keycloak error page (no redirect) when essential.
- A refreshed token's `acr` followed the session's most recent authorization response, and with a small Max Age a refresh still said `mfa` after the level had expired for browser requests.
- With the default OTP policy, a code that was already accepted is refused if used again within its 30 seconds.

## 3. What this means

1. **`auth_time` cannot prove a fresh second factor.** It is the time of the last authentication of any kind. The roadmap's assumption ("requires the expected `acr` and an `auth_time` within the allowed age") is wrong on its second half and is corrected by the ADR.
2. **`acr=mfa` proves a code was just entered only when the level's Max Age is 0.** With a longer Max Age, Keycloak answers silently and the application cannot tell when the code was entered.
3. **So freshness is the application's own clock.** With level-2 Max Age 0, every step-up request asks for the code. When the callback of a step-up the BFF itself started returns `acr=mfa` for the same user and session, the BFF records the time on the application session. The refund authorizer compares that time with the allowed period (PBD-25).
4. **Do not send `max_age` or `prompt=login`**: they ask for the password as well.
5. **Never take step-up state from refreshed tokens.**
6. **A failed or abandoned step-up produces no callback.** Nothing is pending on the server in that case, because the refund is sent only after a successful step-up; the POS simply still shows the refund as not started.
7. **Staff who never refund are not affected**: an ordinary sign-in asked for the password only and returned `pwd`.
8. **Enrolment needs no separate project**: a user without an authenticator is taken to Keycloak's enrolment page on their first step-up. Whether to enrol people beforehand is an operational choice (OQ-09).

## 4. Proposed realm change (for review; applied nowhere)

At realm level, plus one client attribute. The fragment below is abbreviated for reading and sets the proposed level-2 maximum age of 0; the exact JSON the spike imported, with every field, is in `spike-step-up/KeycloakRealm.StepUpSpike.cs.txt`. Keycloak listed its built-in flows unchanged beside it.

```json
{
  "browserFlow": "stepup browser",
  "authenticationFlows": [
    { "alias": "stepup browser", "providerId": "basic-flow", "topLevel": true, "builtIn": false,
      "authenticationExecutions": [
        { "authenticator": "auth-cookie", "requirement": "ALTERNATIVE", "priority": 10 },
        { "authenticatorFlow": true, "flowAlias": "stepup forms", "requirement": "ALTERNATIVE", "priority": 20 } ] },
    { "alias": "stepup forms", "providerId": "basic-flow", "topLevel": false, "builtIn": false,
      "authenticationExecutions": [
        { "authenticatorFlow": true, "flowAlias": "stepup level 1", "requirement": "CONDITIONAL", "priority": 10 },
        { "authenticatorFlow": true, "flowAlias": "stepup level 2", "requirement": "CONDITIONAL", "priority": 20 } ] },
    { "alias": "stepup level 1", "providerId": "basic-flow", "topLevel": false, "builtIn": false,
      "authenticationExecutions": [
        { "authenticator": "conditional-level-of-authentication", "authenticatorConfig": "stepup loa 1", "requirement": "REQUIRED", "priority": 10 },
        { "authenticator": "auth-username-password-form", "requirement": "REQUIRED", "priority": 20 } ] },
    { "alias": "stepup level 2", "providerId": "basic-flow", "topLevel": false, "builtIn": false,
      "authenticationExecutions": [
        { "authenticator": "conditional-level-of-authentication", "authenticatorConfig": "stepup loa 2", "requirement": "REQUIRED", "priority": 10 },
        { "authenticator": "auth-otp-form", "requirement": "REQUIRED", "priority": 20 } ] }
  ],
  "authenticatorConfig": [
    { "alias": "stepup loa 1", "config": { "loa-condition-level": "1", "loa-max-age": "36000" } },
    { "alias": "stepup loa 2", "config": { "loa-condition-level": "2", "loa-max-age": "0" } }
  ]
}
```

Client `vietstar-web`, new attribute: `"acr.loa.map": "{\"pwd\":\"1\",\"mfa\":\"2\"}"`.

This replaces the realm's browser flow, so it is a change to an authentication flow. On an existing realm such as DEMO's it cannot be applied by editing the file alone, because the file is imported only when a realm is created; how an existing realm is brought to the new flow is an open point. Either way it needs the owner's explicit approval (`AGENTS.md`).

## 5. The five outcomes the discovery plan asked for

| Outcome | State |
| --- | --- |
| Step-up succeeds with a code | Observed (b) |
| It is refused without one | Observed (f, e): nothing reaches the application |
| It expires after the configured period | Design: the application's own timestamp and PBD-25. Keycloak's own expiry of a level was observed (c), but the proposal does not rely on it. To be tested in 06.6b |
| It does not survive a new session | Design: the timestamp is on the application session row. To be tested in 06.6b |
| It grants no permission by itself | Design: the authorizer checks the permission first, then the step-up. To be tested in 06.6b |

## 6. Enrolment and recovery (draft procedure; OQ-09 is the owner's)

1. Before go-live, each holder of the refund permission signs in and performs one step-up; Keycloak shows the enrolment page and the person scans the code with an authenticator application on their own phone.
2. Lost or replaced phone: an administrator removes the person's one-time-code credential in Keycloak's administration console; the next step-up enrols the new device. (Standard Keycloak administration; not exercised in the spike.)
3. At least two people who can refund per shift, so that a lost phone does not stop refunds (OQ-09).
4. Recovery codes are a supported Keycloak feature since 26.3 (its release notes) and could be enabled later; not proposed for the MVP.

## 7. Not verified

- The flow through the BFF itself, with PAR; only Keycloak's behaviour was observed, with the test acting as the relying party.
- Completing enrolment from a step-up request, and the result that follows.
- The pages with the Vietstar sign-in theme (the test image used Keycloak's default theme).
- Removing a credential as the recovery path; brute-force lockout on repeated wrong codes.
- How the flow change reaches an existing realm.
- Whether a second sign-in on another device, sharing no browser session, behaves the same (expected: it is a separate session and needs its own step-up).
