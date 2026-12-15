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
  - the output `tunnel_token`, which is sensitive.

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
     connector a fixed address on the DEMO network, and extend the Caddyfile
     template's `trusted_proxies` and `client_ip_headers`.
   - `noindex` stays on until the site is meant to be indexed.
   - After the [cutover](cutover.md), Keycloak's `hostname` must also be the
     public hostname, so the OIDC issuer and redirects match the tunnel.
   - A real SMTP relay ([e-mail](smtp.md)) and removal of test data.
4. Plan and apply the tunnel root:

   ```powershell
   terraform -chdir=infra/terraform/environments/cloudflare-tunnel plan -var enabled=true ...
   ```

   Then put the token into the DEMO secrets file as `cloudflare_tunnel_token`
   and run `task demo:up`; never pass the token on a command line.

## Remaining token exposure (not yet remediated)

Audit finding SEC-03 is only partly closed. The DEMO root and the connector no
longer see the token, but the tunnel root still does:

- `environments/cloudflare-tunnel` reads the token through the
  `cloudflare_zero_trust_tunnel_cloudflared_token` data source and returns it
  as the `tunnel_token` output. Terraform keeps both, in plain text, in that
  root's state; `sensitive = true` hides it only from plan and apply output.
- The root has no backend, so `terraform apply` would write that state to
  `infra/terraform/environments/cloudflare-tunnel/terraform.tfstate` inside the
  checkout. `*.tfstate*` is git-ignored and Graphify-ignored, but the file is
  not owner-only and is not under the state directory the other roots use.
- The tunnel has never been applied: no such state exists today.

Before enabling the tunnel, the owner decides how to close this, for example:
keep the root's state under the owner-only state directory (a `-state` path
or backend like the other roots), stop exporting the token as an output and
copy it from the Cloudflare dashboard instead, and decide whether the token
belongs in Doppler. It is not in `infra/config/secrets.json` today, so
`task secrets:*` does not manage it.
