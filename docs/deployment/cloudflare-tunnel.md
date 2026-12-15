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
   and run `task demo:up`; never pass the token on a command line. The tunnel
   root's own state still holds the token, so keep that state
   private like every other state. Whether the token also goes into Doppler is
   decided when the tunnel is enabled; it is not in `infra/config/secrets.json`
   today, so `task secrets:*` does not manage it.
