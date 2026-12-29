# Tailscale access

> **Status (2026-12-25):** the laptop is the temporary server of the DEMO, and the owner has turned **Funnel on** for
> port 443: the DEMO at `https://<device>.<tailnet>.ts.net` is open to the internet, not to the tailnet only. Its server
> is still this machine, so it is down while the laptop sleeps, restarts or is offline. Grafana, when served, is on port
> 3300 for the tailnet only ([Monitoring](../infrastructure/monitoring.md#set-it-up)).

The DEMO uses the **existing** Tailscale Windows client on the laptop. Nothing
is installed in Docker. No subnet route, exit node, SSH or tag is added, and
the device name, account and other preferences stay as they are. The laptop
already advertises one subnet route of the owner's; it is left untouched.
The DEMO behind Serve runs the .NET, Angular and Keycloak stack since the
[cutover](cutover.md); Serve's mapping to Caddy did not change with it.

## Private HTTPS with Serve

```powershell
task demo:tailscale:serve
```

```powershell
task demo:tailscale:doctor
```

```powershell
task demo:tailscale:stop
```

- `serve` runs `tailscale serve --bg --yes --https=443 http://127.0.0.1:18090`.
  The real demo uses port 443 and verification instances use 8443.
- `serve` refuses to replace a different mapping on the same port, and
  refuses a port that has Funnel on. It changes nothing else.
- `stop` removes only this instance's mapping (`tailscale serve
  --https=<port> off`).
- `--bg` keeps the mapping across reboots and client restarts.
- Tailscale provisions the Let's Encrypt certificate for
  `<device>.<tailnet>.ts.net`. The first request after enabling it took about
  8 s; later requests took 35–60 ms from this device.
- Certificates are published in Certificate Transparency logs, so the device
  and tailnet names become public, but not reachable. This was already the
  case once HTTPS was enabled for the tailnet.
- Only devices in the tailnet that the access policy allows can connect, unless Funnel is on for the port.
- While Funnel is on, `serve` refuses the port and `doctor` reports "Funnel disabled" as failed. Both are expected.

### What Serve sends to the DEMO

- It sets `X-Forwarded-For` to the connecting tailnet device's address,
  **overwriting** any value the client sent.
- It sets `X-Forwarded-Proto: https`, and keeps the original `Host`.
- It adds `Tailscale-User-Login`, `Tailscale-User-Name` and
  `Tailscale-User-Profile-Pic`, and strips forged copies of them.
- Caddy removes all `Tailscale-*` headers before they reach the server.
- Vietstar never uses tailnet identity for authorization, and does not map
  tailnet users to Vietstar accounts. Users sign in with Vietstar
  credentials.

Verified on Docker Desktop: a login sent through Serve with a forged `X-Forwarded-For` was
recorded with the real tailnet address. See
[ADR 0006](../adr/0006-self-hosted-demo-deployment.md#edge-proxies-and-production-settings).
Tailscale documents the identity headers but not `X-Forwarded-For`
([Serve](https://tailscale.com/kb/1312/serve)), so that header's behaviour is known from this test alone.

Serve connects to the DEMO's loopback port, and the container engine passes the connection on to Caddy. Caddy
believes `X-Forwarded-For` only from the peer that engine delivers loopback connections from: the network gateway
on Docker, Caddy's own address on rootless Podman
([Proxy trust and client addresses](demo.md#proxy-trust-and-client-addresses)). On Podman the chain was tested with
a stand-in for Serve (`task test:proxy:client-ip`); a real request from a second tailnet device is still to be
checked there (step 4 of the [second-device checklist](#second-device-checklist)), and so is a request through
Funnel on either engine.

## Access policy (optional, owner-managed)

The default policy of a personal tailnet lets every device of the owner reach
every other. To share the demo with specific people later, invite them and
restrict them to this device and port in the admin console's access controls.
Merge a fragment like this by hand:

```jsonc
// Grants only HTTPS to the demo device. Adjust users and tags to the tailnet.
"tagOwners": { "tag:vietstar-demo": ["autogroup:admin"] },
"grants": [
  { "src": ["group:vietstar-viewers"], "dst": ["tag:vietstar-demo"], "ip": ["tcp:443"] }
]
```

Tagging the device (`environments/tailnet`, disabled) changes its ownership:
a tagged device has no user identity, and its node key does not expire.
Decide this deliberately. The Terraform root does not manage the policy file,
because `tailscale_acl` would replace all of it.

## Funnel (public internet)

```powershell
task demo:tailscale:funnel
```

```powershell
task demo:tailscale:funnel -- -ConfirmPublicExposure
```

```powershell
task demo:tailscale:funnel -- -Off
```

The first form refuses and lists the preconditions. The second enables Funnel
and the third disables it. Funnel was off until the owner enabled it for the DEMO (seen on 2026-12-25). After turning it
off, `task demo:tailscale:serve` restores private access.

What enabling it asks for, and is worth checking while it is on:

- The owner approves public exposure in writing.
- The tailnet policy grants the `funnel` node attribute.
- Funnel works only on ports 443, 8443 and 10000, has bandwidth limits that
  are not published, and is subject to certificate rate limits.
- `noindex` is reviewed.
- A real SMTP relay is configured.
- Test data and accounts have been removed.
- The **Personal plan is for non-commercial use only**: a business demo on
  the public internet needs a paid plan, or another route such as Cloudflare
  Tunnel ([Cloudflare Tunnel](cloudflare-tunnel.md)).

## Second-device checklist

Run this from another device signed in to the same tailnet (a phone, or a
second computer). Only this laptop was tested in Phase 05.3.

1. `tailscale status` (or the app) shows the laptop online.
2. Open `https://<device>.<tailnet>.ts.net/`. The page loads with a valid
   certificate and no warning.
3. Open `/products`, a product page and `/contact`. Photographs load.
4. Open `/login` and sign in with a DEMO account (the dashboard follows). Sign out, and sign in again.
   On the laptop, the newest session's `client_ip` in `identity_sessions` is this device's tailnet address
   (`tailscale ip` on the device), not an address of the DEMO network.
5. In the browser's developer tools, the session cookie is `Secure` and
   `HttpOnly`, and the response has `X-Robots-Tag: noindex, nofollow` and
   `Strict-Transport-Security`.
6. `http://<device>.<tailnet>.ts.net/` (plain HTTP) and other ports of the
   laptop do not serve the demo.
7. From a device **outside** the tailnet (mobile data, Tailscale off), the
   name does not resolve or connect.
8. Record the device type, the date and the results in the deployment notes.
