# Cloudflare Tunnel (prepared, disabled)

Phase 05.3 prepares, but does not enable, a public route through Cloudflare
Tunnel for a future public website. No Cloudflare account, domain or DNS
record was created, and no Quick Tunnel is used.

## What exists

- **`infra/terraform/environments/cloudflare-tunnel`** (provider
  `cloudflare/cloudflare` 5.30.0). It is a separate root with
  `enabled = false`. When enabled, it creates:
  - a remotely managed tunnel;
  - its ingress (`<hostname>` → `http://vietstar-one-demo-caddy:8080`, then a
    404 catch-all);
  - a proxied CNAME to `<tunnel id>.cfargotunnel.com`;
  - optionally, a Cloudflare Access application that admits only listed
    e-mail addresses;
  - the output `tunnel_id` (an identifier, not a credential).

  The root never reads the connector token, so neither its state nor its
  outputs hold it (see [Token handling](#token-handling)).

  The API token comes only from `CLOUDFLARE_API_TOKEN`.
- **`infra/terraform/modules/cloudflared`**, used by the DEMO root only when
  the DEMO secrets file holds `cloudflare_tunnel_token`. It runs the pinned
  `cloudflared` connector:
  - on the DEMO network, with a read-only root filesystem and no
    capabilities;
  - with the token in an owner-only file that `task demo:up` writes and
    mounts read-only at `/run/secrets/tunnel_token` (`TUNNEL_TOKEN_FILE`).
    The token never reaches the command line, the container's environment,
    or the DEMO root's variables and state;
  - with no host ports, because the connector dials out to Cloudflare.

## Before enabling (owner)

1. A domain on Cloudflare that the owner controls, and approval for public
   exposure.
2. A scoped API token:
   - Account: Cloudflare Tunnel Edit;
   - Zone: DNS Edit;
   - Access: Apps and Policies Edit, if Access is used.
3. Changes that must come **with** the tunnel. They are not applied
   automatically:
   - The DEMO `public_url` must be the public hostname. Caddy then accepts it,
     and trusted origins, canonical links and mail links use it.
   - Caddy must trust the connector's address for `X-Forwarded-For`, and the
     real client address must come from `Cf-Connecting-IP`. Give the
     connector a fixed address on the DEMO network, name it in
     `edge_forwarders` beside the engine's port forwarder
     ([Proxy trust and client addresses](demo.md#proxy-trust-and-client-addresses)),
     and extend the Caddyfile template's `client_ip_headers`. The connector
     reaches Caddy from its own container on every engine; this path has not
     been tested on any, and needs a real request through the tunnel before
     the limits per client address are relied on.
   - `noindex` stays on until the site is meant to be indexed.
   - After the [cutover](cutover.md), Keycloak's `hostname` must also be the
     public hostname, so the OIDC issuer and redirects match the tunnel.
   - A real SMTP relay ([e-mail](smtp.md)) and removal of test data.
4. Plan and apply the tunnel root:

   ```powershell
   terraform -chdir=infra/terraform/environments/cloudflare-tunnel plan -var enabled=true ...
   ```

   Then fetch the connector token for the `tunnel_id` output from Cloudflare
   and store it as `cloudflare_tunnel_token` (see [Token handling](#token-handling)),
   and run `task demo:up`. Never pass the token on a command line.

## The fallback page behind Cloudflare (check before launch)

When an upstream is down the edge answers browsers with [its own page](blue-green.md#when-an-upstream-is-down) and 502 or
504. Whether a visitor sees that page through Cloudflare is not known yet; it was not tested, since the tunnel is off.

| Status from the edge | What Cloudflare's documentation says (read on 2026-12-25) |
|---|---|
| 502, 504 | Cloudflare shows a page with its own branding when the origin answers a standard [502 or 504](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-502-504/). So the edge's page is probably replaced. Letting the origin's page through ("Origin Error Pages") is for [Enterprise plans](https://developers.cloudflare.com/rules/custom-errors/) |
| 503 | Error Pages do not apply to 503. The [503 page](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-503/) tells an origin's body by the absence of the word "cloudflare", so it appears to pass |
| none (the connector cannot reach Caddy, or is offline) | Cloudflare's own 502 "Unable to reach the origin service", or error 1033 ([tunnel errors](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/troubleshoot-tunnels/common-errors/)) |

It does not cache these: 5xx are outside its [default caching](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/),
and the page has `no-store`.

Check it once the tunnel serves a verification instance, before the public launch (issue #57):

1. Stop that instance's renderer, never the DEMO's, and open the public address in a browser. The edge's page says
   "Trang web tạm thời gián đoạn" and "Mã lỗi HTTP 502".
2. `curl -sD - -H 'Accept: text/html' https://<hostname>/`. From the edge: `Retry-After: 30`, the page's
   `Content-Security-Policy` and that text. From Cloudflare: its branding or the word "cloudflare" in the body, without them.
3. Compare with Caddy's log: an entry for the request means the edge answered, whatever the visitor saw.
4. Start the renderer and check that the next request is a normal page.

If Cloudflare replaces the page, the owner decides: accept its page, configure one there, or let the edge answer 503.

## Token handling

Audit finding SEC-03. The connector token is a credential: anyone holding it
can run a connector for the tunnel. It reaches only the connector:

- **Not through Terraform.** The tunnel root creates the tunnel with
  `config_src = "cloudflare"` and no `tunnel_secret`, and it has no token data
  source or output: `sensitive = true` would hide a value from plan output but
  still store it in plain text in the state, so the root does not read it at
  all. Its state holds identifiers only.
- **From Cloudflare to the secret store.** The owner fetches the token with
  `cloudflared tunnel token <tunnel_id>` or from the dashboard (Networks →
  Tunnels → the tunnel → install command) and stores it as
  `cloudflare_tunnel_token` without echoing it: through standard input or an
  owner-only file, never as a command-line argument
  ([secrets management](../security/secrets-management.md)).
- **Into the connector as a file.** `task demo:up` writes it to the owner-only
  `cloudflared/tunnel_token` file, mounted read-only at
  `/run/secrets/tunnel_token` (`TUNNEL_TOKEN_FILE`). The DEMO root's variables
  and state never hold it.

Doppler (`stg`, DEMO) is the intended source, like the other managed DEMO
credentials. Adding `cloudflare_tunnel_token` to Doppler and to
`infra/config/secrets.json` (so `task secrets:sync` writes it) is an owner
decision. Until then the owner puts it into the DEMO secrets file by hand.

After the first apply, confirm that the state holds no secret. This prints a
boolean only:

```powershell
terraform -chdir=infra/terraform/environments/cloudflare-tunnel show -json |
  jq '[.values.root_module.resources[] | select(.type == "cloudflare_zero_trust_tunnel_cloudflared") | .values.tunnel_secret] | all(. == null)'
```

**Exposure today.** The tunnel was never applied: no tunnel, token or state
exists, in any checkout or backup, so nothing needs rotating. A state written
by the earlier version of this root (before this change) would have held the
token; there is none.

**Rotation**, if a token is ever exposed (owner-approved):

1. Rotate the tunnel's secret at Cloudflare (dashboard, or the tunnels API).
   This invalidates every token issued before it, so running connectors stop.
2. Fetch the new token as above and replace `cloudflare_tunnel_token` in the
   secret store.
3. Run `task demo:up`, so the connector gets the new file, and check that the
   tunnel is healthy.
4. Delete any file or backup that held the old token.
