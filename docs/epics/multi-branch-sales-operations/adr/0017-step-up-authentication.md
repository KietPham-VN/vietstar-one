# ADR 0017 — Step-up authentication for refunds

**Status** Proposed, 2026-12-18 (EPIC-POS-001, discovery W5; settles PTD-08, with PBD-25). A proposal inside the epic folder until the owner accepts it. Amends ADR 0009 in one point. Applying its realm change to any existing realm needs the owner's explicit approval.

## Context

Refunds are protected by a second factor at Keycloak (CBD-14); the application builds no authenticator, code check or token issuer of its own. ADR 0009 states that no token claim is trusted for authorization. A spike on the pinned Keycloak 26.8.2 established how step-up behaves; the observations are in the [discovery paper](../discovery/w5-step-up-authentication.md). The ones that decide the design:

- In a signed-in session, a request for the higher level asks for the one-time code only, and the ID token then says `acr=mfa`.
- `auth_time` is the time of the last authentication of any kind. It can be recent without any code having been entered, and no claim states when the second factor was performed.
- With the level's Max Age set to 0, Keycloak asks for the code on every such request; with a longer Max Age it answers silently.
- `max_age` and `prompt=login` ask for the password as well.
- A wrong or abandoned code, or a missing authenticator, never returns to the application.
- Refreshed tokens can carry a stale `acr`.

## Decision

1. **Keycloak** The realm's browser flow becomes the documented two-level flow: level 1 password, level 2 one-time code, with **level 2 Max Age 0**. The client maps `pwd` to level 1 and `mfa` to level 2. An ordinary sign-in is unchanged: password only.
2. **Starting a step-up** A new BFF endpoint, for a signed-in session only, starts an ordinary authorization request with `acr_values=mfa` and a validated return address, marked as a step-up in the request's protected state. No `max_age`, no `prompt`. The request is pushed server to server as today, so the browser cannot alter it.
3. **Completing it** On the callback of a request marked as a step-up, the BFF requires: the usual validation; `acr` exactly `mfa`; the same subject and the same Keycloak session as the application session that started it. Then one command records the time, **from the application's clock**, on that application session, and writes an audit record. It creates no new session. Anything else leaves the session as it was.
4. **Enforcing it** The refund authorizer checks the permission first and then that the session's step-up time is within the allowed period (PBD-25, proposed 5 minutes). Otherwise it answers with a new error code, `step_up_required`, and the POS starts the step-up and returns to the same order.
5. **What is never used** `auth_time`, `amr`, and any claim of a refreshed token. The session refresher never touches the step-up time.
6. **Storage** One nullable timestamp on the application session (an expansion). It ends with the session, so a new sign-in needs a new step-up.
7. **Enrolment and recovery** Keycloak's own enrolment page on the first step-up, and removal of the credential by an administrator for a lost device. No change to the sign-in theme is needed: its one-time-code and enrolment pages exist.

**ADR 0009, amended sentence** Permissions are recomputed from the database on every request, and no token claim grants a permission. One claim is used as evidence and nothing more: `acr` on the ID token of an authorization response to a step-up request that the BFF itself started, which shows that the user has just passed the second factor.

## Consequences

- A refund costs the employee one six-digit code, at most once per allowed period.
- Staff who do not refund see no change.
- The step-up proves nothing about permission; a user without the refund permission gains nothing by stepping up.
- A step-up that the user abandons leaves nothing pending.
- The realm's browser flow changes for everyone who signs in. It is tested in `task test:security` on the disposable realm before any existing realm is touched.

## Alternatives rejected

- **Trusting `auth_time` or `max_age` for freshness**: shown not to prove that a code was entered.
- **A longer level Max Age with Keycloak deciding freshness**: the application could not tell a fresh code from a silent answer, and the effective period could reach twice the intended one.
- **`prompt=login` on every refund**: asks for the password too; slower and no safer.
- **Checking a one-time code in the application**: a custom authenticator (against CBD-14).
- **A second Keycloak client for step-up**: a second set of credentials and sessions for no gain.

## Open points

- How the flow change is applied to an existing realm (the realm file is imported only at creation).
- The spike observed Keycloak directly; the BFF path, enrolment to completion, the themed pages and the recovery steps are tested in 06.6b.
- OQ-09: who enrols, on whose devices, who resets.
