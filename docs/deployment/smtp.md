# E-mail for the DEMO

Keycloak sends every account mail (set-password, e-mail verification and
password reset); the application sends none. `task demo:up` renders the realm's
`smtpServer` from the instance's settings and secrets (`Get-RealmSmtp` in
`infra/scripts/demo/stack.ps1`):

- a verification instance with a test mailbox uses its private Mailpit;
- otherwise `smtp.url` (secrets) and `smtp.from` (secrets or settings) give the
  relay. Two transports are supported, both encrypted:
  - `smtp://user:password@host:port`: **STARTTLS is required** (port 587 when
    omitted). Keycloak refuses to send when the relay does not offer it, so it
    never falls back to plain SMTP;
  - `smtps://user:password@host:port`: **implicit TLS** (port 465 when
    omitted).

  In both, Keycloak checks the relay's certificate chain and host name. Any
  other scheme is refused by the secrets schema (`infra/config/secrets.json`)
  and when the realm is rendered;
- with neither, the realm keeps its placeholders (`smtp.invalid`) and no mail
  is delivered.

## Transport security (verified)

Verified on 2026-12-15 against the pinned Keycloak 26.8.2 and Mailpit 1.34.1
on an isolated Docker network: a throwaway test CA that Keycloak trusted, and
Keycloak's "test connection" (`testSMTPConnection`) to a test address. No real
relay or mailbox was involved.

| Relay | Keycloak setting | Result |
|---|---|---|
| Plain SMTP, no STARTTLS offered | STARTTLS | Refused ("STARTTLS is required but host does not support STARTTLS"); nothing delivered |
| STARTTLS offered, not required | STARTTLS | Delivered over TLS |
| STARTTLS, trusted certificate, right name | STARTTLS | Delivered |
| STARTTLS, self-signed certificate | STARTTLS | Refused; nothing delivered |
| STARTTLS, trusted certificate, wrong host name | STARTTLS | Refused; nothing delivered |
| Implicit TLS, trusted certificate, right name | SSL (`smtps://`) | Delivered |
| Implicit TLS, self-signed certificate | SSL | Refused; nothing delivered |
| Implicit TLS, trusted certificate, wrong host name | SSL | Refused; nothing delivered |
| Implicit TLS | STARTTLS (wrong mode) | Refused; nothing delivered |

Only the test mailboxes of verification instances and the candidate stack use
plain SMTP, to a Mailpit on the instance's private network.

## Status

- **DEMO: e-mail is disabled.** No relay credentials have been provided
  (`SMTP_URL` is optional and not set; see
  [Secrets management](../security/secrets-management.md)). Administrators set
  temporary passwords (`task demo:bootstrap-admin -- -PasswordStdin`, or the
  user screens); self-service password reset sends nothing.
- **Verification instances and the candidate stack** deliver to a private
  Mailpit published on loopback only. The Playwright activation and reset flows
  pass through it. This proves Keycloak's mail flow end to end, but not
  delivery to the internet. **External delivery has not been tested.**

## Configuring a relay (Brevo or similar)

1. Create the sending identity at the provider. Use a domain the owner
   controls, because `*.ts.net` addresses cannot be used as senders.
2. Add the DNS records the provider gives for that domain:
   - **SPF**: a TXT record on the domain that includes the provider, for
     example `v=spf1 include:spf.brevo.com ~all`. Merge it with any existing
     SPF record; a domain may have only one.
   - **DKIM**: the TXT (or CNAME) records for the provider's selector(s),
     exactly as shown in its console.
   - **DMARC**: TXT on `_dmarc.<domain>`. Start with
     `v=DMARC1; p=none; rua=mailto:<reports address>`. Move to
     `p=quarantine` once reports show aligned SPF/DKIM.
3. Create an SMTP key at the provider. Do not use the account password.
4. Put the settings into the DEMO's **secrets** file, not the settings file,
   because the URL contains the key. The URL's source is Doppler config `stg`
   ([Secrets management](../security/secrets-management.md)): store it there as
   `SMTP_URL` (dashboard, or `doppler secrets set SMTP_URL --project
   vietstar-one --config stg` and paste it at the prompt, never as an
   argument), add only `"smtp": { "from": "..." }` to the file below, then run
   `task secrets:sync -- -Environment demo -AcceptChanges`, which writes
   `smtp.url` beside it. Without Doppler, edit
   `$env:VIETSTAR_DEMO_STATE_DIR\default\secrets.tfvars.json` (on the owner's laptop
   `D:\State\vietstar-one\demo\default\secrets.tfvars.json`) and add both:

   ```json
   "smtp": {
     "url": "smtp://<login>:<url-encoded key>@smtp-relay.brevo.com:587",
     "from": "Vietstar One <no-reply@<your domain>>"
   }
   ```

5. Run `task demo:up` (or the next `demo:deploy`). Then trigger "forgot
   password" for a test account and confirm the message arrives. Check its
   headers for `spf=pass`, `dkim=pass` and `dmarc=pass`.

## Limitations

- Set-password and reset links point at Keycloak under the DEMO public URL
  (`/auth/realms/vietstar/...`), the tailnet address. They work only for
  recipients who are in the tailnet.
- The token in a link is single-use and expires. Caddy removes it from access
  logs.
- Free relay tiers have daily limits. The demo sends mail only for account
  activation and password reset.
