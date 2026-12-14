# Migration candidate stack (Phase 05.6)

The candidate runs the .NET backend, the Angular renderer and Keycloak together, production-configured, on this
machine. It exists to verify the migration end to end (OIDC sign-in through Caddy, uploads to Garage, back-channel
logout, account disable) before any cutover. It shares nothing with DEV (`environments/local`) or DEMO
(`environments/demo`): the prefix, network, volumes, ports, Terraform state and credentials are its own, and every
credential is synthetic, generated on this machine. Nothing comes from Doppler.

```text
browser ── https://candidate.vietstar.test:18443 ── vietstar-candidate-tls      172.31.252.11  Caddy, internal CA (stands in for Tailscale Serve)
                                         │ X-Forwarded-For = peer
                                      vietstar-candidate-caddy    172.31.252.10  edge (Caddyfile.candidate.tftpl)
                     ┌───────────────────┼──────────────────────────┐
     gRPC-Web, /api, /media, sitemaps    │ /auth/realms, /auth/resources        everything else
                     │                   │                          │
   pod vietstar-candidate-app 172.31.252.20       vietstar-candidate-keycloak   vietstar-candidate-web
     ├ vietstar-candidate-server (:8000, :50051)   (/auth, theme JAR)            (Angular SSR :4000)
     └ vietstar-candidate-garage (S3 on 127.0.0.1:3900)
   vietstar-candidate-worker (outbox, Keycloak provisioning)
   vietstar-candidate-postgres (databases vietstar_candidate and keycloak)
   vietstar-candidate-mailpit (Keycloak mail; web UI http://127.0.0.1:18026)
```

- The edge trusts `X-Forwarded-For` only from the TLS front; the server and Keycloak trust only the edge.
- The issuer is public (`https://candidate.vietstar.test:18443/auth/realms/vietstar`). The server and worker reach discovery,
  tokens, keys and the Admin REST API at `http://keycloak:8080/auth/` (Keycloak runs with
  `hostname-backchannel-dynamic`). Keycloak calls back-channel logout at `http://server:8000/api/auth/backchannel-logout`.
- The realm is imported from `infra/keycloak/realm/vietstar.json` on first start, with the `VIETSTAR_*` placeholders
  filled in an owner-only file; an existing realm is never overwritten.
- Keycloak hashes with Argon2id at the legacy parameters (memory 19456 KiB, 2 iterations, parallelism 1).

## Operating it

```powershell
task candidate:build     # three images tagged local-<commit>
task candidate:up        # network, PostgreSQL, Garage, migrations, then everything else
"<temporary password>" | task candidate:bootstrap-admin -- -Username admin -Email admin@example.test
task candidate:status
task candidate:logs -- -Service server
task candidate:stop      # task candidate:start brings it back
task candidate:remove -- -Confirm
```

The public host is `candidate.vietstar.test` (a reserved test domain), not `localhost`: in production the server refuses
loopback origins, `*.localhost` included, and the candidate keeps that rule. No host setting changes: only clients map
the name to 127.0.0.1, for example `curl --resolve candidate.vietstar.test:18443:127.0.0.1` or Chromium's
`--host-resolver-rules="MAP candidate.vietstar.test 127.0.0.1"` (the Playwright run sets it). Containers never resolve
it; they use the internal aliases. The certificate comes from the TLS front's internal CA, recreated with the
container; clients accept it explicitly (`curl -k`, Playwright `ignoreHTTPSErrors`). The test mailbox shows Keycloak's mail (activation, password reset).

Private files live in `$VIETSTAR_CANDIDATE_STATE_DIR` or, when it is not set, in a `candidate` directory next to the
DEMO state directory (`VIETSTAR_DEMO_STATE_DIR`, e.g. `D:\State\vietstar-one\candidate`), owner-only:
`secrets.json` (the synthetic credentials), `mounted-secrets/` (the files the containers read at `/run/secrets`),
`images.json`, the Terraform state and its data directory. `remove` deletes the containers, volumes, network and state;
the synthetic secrets stay so a new stack can reuse them.
