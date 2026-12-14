# Windows host lifecycle

The DEMO runs on the owner's laptop, so its availability is the laptop's. It
runs the published Rust release image until the owner-approved
[cutover](cutover.md); the host settings below apply unchanged to the .NET,
Angular and Keycloak services after it.
The settings below were inspected read-only in Phase 05.3. Nothing was
changed: each change is an owner decision.

| Setting (inspected) | Value | Effect on the DEMO |
|---|---|---|
| Sleep on AC power | Never | Stays up while plugged in |
| Sleep on battery | After 10 minutes | Unreachable once the laptop sleeps on battery |
| Docker Desktop "Start when you sign in" | Off | After a reboot, nothing runs until Docker Desktop is opened |
| Tailscale service | Running, automatic | The client starts with Windows |
| Tailscale "Run unattended" | Off | Serve stops answering when the owner signs out or before the first sign-in |
| Power states | S0 low-power idle (Modern Standby), S3, hibernate | Modern Standby may suspend Docker's VM |

## What happens when…

- **The owner signs in after a reboot.**
  1. Tailscale reconnects, and the Serve mapping comes back (`--bg`).
  2. The owner opens Docker Desktop, because it is not set to start
     automatically.
  3. The engine restores the DEMO containers (`restart = unless-stopped`) in
     dependency order: the pod before the server and Garage.
  4. Run `task demo:status` and `task demo:smoke` to confirm.
- **The owner signs out or locks the laptop.** Locking is fine. Signing out
  stops Docker Desktop (a per-user application) and, without unattended mode,
  the Tailscale connection.
- **The laptop sleeps or hibernates.** Everything pauses. Requests time out
  until it wakes. Docker Desktop resumes the containers on wake.
- **Windows Update restarts the laptop.** Same as a reboot. Schedule active
  hours so updates do not restart it during a demonstration.
- **`task infra:restart` or `task infra:stop` for DEV.** The DEMO is not
  touched: separate containers, network and state. This was verified.

## Options for higher availability (owner decisions)

None of these was applied. Each one changes the laptop's behaviour beyond the
DEMO.

1. Docker Desktop → Settings → General → *Start Docker Desktop when you sign
   in*.
2. Tailscale tray → Preferences → *Run unattended*, or
   `tailscale set --unattended=true`. Tailscale then stays connected while
   signed out. Other Windows users cannot change Tailscale settings until
   this is turned off.
3. Disable node-key expiry for this device in the Tailscale admin console,
   so the device does not drop off the tailnet after the expiry period.
4. Keep the laptop on AC power, or lengthen the sleep timeout on battery.
   Lid-close and sleep settings are under Settings → System → Power.
5. Windows Update active hours.

Docker Desktop runs only while a user is signed in, so a laptop does not make
the DEMO "always on". For an always-available deployment, move the same
Terraform root and image to a small Linux host or VM. Nothing in the image or
the Terraform root is Windows-specific; only `demo.ps1` assumes PowerShell 7.
