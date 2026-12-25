# Fallback page at the edge (issue #59): plan and results

**Status** Implemented on branch `feat/edge-fallback-page`, 2026-12-25. Not merged and not applied to DEMO; both are
the owner's. How it behaves in operation is in the
[runbook](../deployment/blue-green.md#when-an-upstream-is-down); this file records what was decided, checked and
measured. The first version of this plan was reviewed; the findings F01 to F08 below come from that review.

## Decisions

- One static Vietnamese page, `infra/config/caddy/unavailable.html`, embedded in the Caddyfile. Caddy needs no
  upstream, mount or file for it, and the `caddy` Terraform module does not change.
- `handle_errors 502 503 504` on the live and the preview origin. The status is kept.
- `response_header_timeout 30s` for the renderer only, `Retry-After: 30`, no script, contact number, countdown or
  automatic reload (owner's decisions).

## What the review found

| | Finding | Result | Evidence and change |
|---|---|---|---|
| F01 | HTML response headers | Partly confirmed | The first plan did not name `Content-Type` and lacked `Referrer-Policy`. Caddy drops all of the site's headers on an error and sends `Server: Caddy`; both routes now share one snippet. The test compares each header's exact value, so a duplicate fails |
| F02 | `Accept` contains `text/html` | Confirmed | It also matched `application/json, text/html;q=0`. HTML must now have the full quality with nothing equal before it, or stand alone and not be refused; `Sec-Fetch-Dest`, when sent, must be `document`; addresses that end like a file are out |
| F03 | Timeout and retry | Confirmed | The first plan called `lb_try_duration` a wait for Keycloak. It only repeats failed attempts. Keycloak that accepts and stays silent was still silent after 35 s. No limit was added for it, see [Limits](#limits) |
| F04 | Deployment safety | Confirmed | A refused deploy was reproduced: schema check, backup, migration step, then the refusal. The first plan also ran `demo:plan` without the release. See [Rolling out](#rolling-out-to-demo-owner) |
| F05 | Partial answers | Confirmed | Documented and tested; no buffering added |
| F06 | Sign-in and retry | Partly confirmed | A `POST` was already never repeated and the logs already had no query string. "Về trang chủ" was added for a sign-in address that no longer works |
| F07 | Monitoring | Partly confirmed | The probes were right already. New finding: with an error route Caddy lowers the reason of a failure to `DEBUG`, so it vanished from the log. A log of its own keeps it |
| F08 | Page design | Confirmed | Public reading scale, brand bar, home link and status added |

## Failure simulation

`task test:proxy:fallback`, pinned Caddy 2.11.9, stand-in upstreams on a disposable internal network. "Page" is the
fallback, "empty" the status with no body. Times are from one run on 2026-12-25.

| Scenario | Expected | Actual | Time |
|---|---|---|---|
| Renderer refuses connections, browser opens a page | 502 page | 502 page | 5.1 s |
| The same, 30 browsers at once | 502 page | 502 page, all 30 | 5.1 s |
| The same, `HEAD` | 502, headers only | 502, headers only | 5.1 s |
| The same, script, style, font, image, `fetch()`, frame, JSON, `*/*` | 502 empty | 502 empty | 5.1 s |
| The same, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS` | 502 empty | 502 empty | 5.1 s |
| Server refuses: `/api`, `/media`, sitemap, gRPC-Web binary and text | 502 empty | 502 empty | 5.1 s |
| Renderer's name does not exist (preview origin) | 502 page | 502 page | 5.1 s |
| Renderer accepts, sends nothing | 504 page | 504 page | 30.0 s |
| Renderer sends its headers after 3 s, 28 s | 200 | 200 | 3.0 s, 28.0 s |
| Renderer drops the connection, `GET` | 502 page after retries | 502 page | 5.1 s |
| Renderer or Keycloak drops the connection, `POST` | 502 empty, sent once | 502 empty, sent once | at once |
| Renderer sends 200 and headers, then disconnects | connection closed | connection closed, no status | at once |
| Renderer sends half a page, then disconnects | 200, cut off | 200, cut off, nothing added | at once |
| Application's own 502, 503, 504 | passed through | passed through | at once |
| Keycloak answers after 3 s; sign-in redirect | 200; 302 | 200; 302 | 3.0 s; at once |
| Keycloak stopped, real one, browser signs in | 502 page | 502 page | 31 s |
| API, gRPC-Web or Keycloak accepts, sends nothing | no answer (as before) | no answer | over 35 s |
| `/healthz`; native gRPC; Keycloak admin console | 200; 415; 404 | 200; 415; 404 | at once |
| Keycloak comes back during the retry | 200 | 200 | when it is back |
| Renderer drops the first attempt only, `GET` | 200, two attempts | 200, two attempts | at once |
| Next requests after a fallback, 30 at once | 200 | 200, Caddy not restarted | at once |

## Other checks

- **Browser** (Chromium, disposable DEMO instance with the real images and its renderer stopped): 320 × 568,
  390 × 844, 768 × 1024, 1363 × 936, 1920 × 1080 and the layout of 200 % zoom. No axe violation (WCAG 2.1 A and AA,
  best practices), no sideways scrolling, targets 48 px high, both links reached with `Tab` with a visible outline.
  "Thử lại" with `Enter` returned to the same filtered product list once the renderer was back. After a failed sign-in
  "Về trang chủ" works, and going back asks Keycloak once, without a loop.
- **Monitoring**: Alloy's own probe configuration against that instance with the renderer stopped: `edge`, `server` and
  `keycloak` succeed, `website` fails with 502; all succeed after recovery. The checks of `scripts/ci/uptime.ts` agree.
  No alert or issue was sent.
- **Rendering**: Terraform's `templatefile` and the tests' own renderer give the same bytes.

| Before | After | On a phone |
|---|---|---|
| ![A blank page](images/issue-59-before.png) | ![The fallback page on a desktop](images/issue-59-after.png) | ![The fallback page on a phone](images/issue-59-after-390.png) |

Before: headless Chromium showing the edge's empty 502; a desktop browser may put its own error page there.

## Rolling out to DEMO (owner)

The Caddyfile is part of the Caddy container, so this change replaces that container. **Until one full apply is done,
every `demo:deploy` is refused**, the owner's hook that deploys a pulled `main` included. The refusal comes after the
backup and the migrations; the live release keeps serving.

Rehearsed on a disposable instance that ran `main`'s edge:

| Step | Result |
|---|---|
| `demo:plan` | replaces Caddy only |
| `demo:deploy` of a new release | refused: "may change only its own slot, but the plan also changes module.caddy..."; no container changed |
| `demo:up -- -Image <new release>` | replaces Caddy, the worker and the live slot's server and renderer; deletes the standby. PostgreSQL, Garage, the pod, Keycloak, the network and the three volumes kept their identity |
| the site meanwhile | refused connections for 6 s (one measurement, small database) |
| `demo:plan` afterwards | no changes |
| `demo:rollback -- -Image <previous release>` | succeeded through the idle slot, 30 s |

1. Pull `main` with `VIETSTAR_NO_AUTODEPLOY=1`, so the hook does not start a deploy that will be refused.
2. `task demo:plan -- -Image <repo>:sha-<commit>` with the release you will run. Its limits are in
   [Changes to shared containers](../deployment/blue-green.md#changes-to-shared-containers). No volume and no network
   may appear in it.
3. With the owner's approval, `task demo:up -- -Image <repo>:sha-<commit>`, the same release. It migrates, but takes no
   backup of its own: run `task demo:backup` before it.
4. `task demo:smoke`. Do not stop a DEMO service to see the page.

There is no standby afterwards, so no instant rollback until the next deploy. If the new **release** is at fault, use
`task demo:rollback -- -Image <previous release>`; it is refused past a contracting migration. If the new **edge** is at
fault, check out the previous commit and run `demo:up` with the *new* release's image: the Caddyfile comes from the
checkout, and an older release refuses a database with newer migrations.

## Limits

- No page when Caddy, Docker, the machine or the tunnel is down.
- Keycloak, the API and gRPC-Web have no response time limit, as before. For Keycloak a limit was considered and left
  out: some of its pages send mail before they answer, on `GET` too, and how long that takes with the mail relay was
  not measured. A limit that is too short would break password resets.
- Other errors of the edge itself, such as 413, still lack the site's security headers, as before.
- Cloudflare may replace the page; to be checked for issue #57
  ([what is known](../deployment/cloudflare-tunnel.md#the-fallback-page-behind-cloudflare-check-before-launch)).

## Proposed separate issue: check shared infrastructure before migrating

Done on 2026-12-25, except the `demo:plan` preview and a backup in `demo:up`: `demo:deploy` plans the idle slot before the
backup, and a refused deploy leaves no slot behind ([Changes to shared containers](../deployment/blue-green.md#changes-to-shared-containers)).
The text below is the proposal as written.

> **[TASK][Infrastructure] Refuse a deploy that changes shared containers before the backup and the migrations**
>
> `demo:deploy` runs the schema check, the backup and the migrations, and only then plans Terraform for the idle slot
> (`Publish-Slot` in `infra/scripts/demo/slots.ps1`). A release whose configuration also changes a shared container is
> refused there, with the database already migrated. Seen on 2026-12-22 and reproduced for issue #59.
>
> Requirements:
> - Before the backup, plan the idle slot with the release's resolved images and apply the same `-Allowed` check.
>   Change no slot state, routing file, container or database when it fails.
> - Name the shared containers in the refusal and the command that applies them.
> - Keep the check before the apply as well: the configuration may change in between.
> - `demo:plan -- -Image` previews what `demo:up -- -Image` does. Today it leaves out the slot's server and renderer and
>   the standby's removal, and lists Keycloak, which `demo:up` keeps.
> - Decide whether `demo:up` takes a backup before it migrates.
>
> Acceptance: a test in `slots.tests.ps1` shows that a refused plan leaves no `backup` or `migrate` call; the rehearsal
> covers a release with a changed edge; an ordinary deploy behaves as before.
