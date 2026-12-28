# Dependency advisories

Known vulnerabilities fail the build. This page records how, and every
exception: the exact dependency, the risk, what blocks removing it, and a
review date.

## Checks

| Dependencies | Check | Fails on |
|---|---|---|
| NuGet packages, direct and transitive | NuGet audit in every restore (`Directory.Build.props`: `NuGetAudit`, mode `all`, level `low`, warnings as errors), and `task verify:deps` (`bun scripts/ci/nuget-audit.ts`, `dotnet list package --vulnerable --include-transitive`) | Any advisory |
| Backend and web images | Grype in the `image-scan` CI job and in the release workflow | Fixable high or critical |
| Keycloak image | Grype in the `image-scan` CI job and in the release workflow | Fixable critical (exception below) |
| Monitoring images and the Playwright image of the local layout checks (upstream, as pinned) | Grype in the `monitoring-images` CI job: changed pins, every push to main, weekly | Fixable critical |

Packages are pinned centrally (`Directory.Packages.props`) and restored in
locked mode from the committed `packages.lock.json` files; Bun installs from
the frozen `bun.lock`. The weekly scheduled CI run catches new advisories when
no dependency changed.

## Exceptions

### Keycloak image: fixable high findings in the upstream image

- **Finding:** the upstream Keycloak 26.8.2 image carries fixable high
  findings (guava, glibc) until Keycloak publishes a rebuilt image.
- **Exception:** the Keycloak image scan fails only on fixable critical
  findings (`.github/workflows/keycloak-theme.yml`).
- **Risk:** Keycloak is reachable only through the edge proxy, which exposes
  `/auth/realms/*` and `/auth/resources/*` and answers 404 for the admin
  console, the master realm, health and metrics.
- **Blocker:** a rebuilt upstream image. Then raise the cutoff to `high` like
  the other images.
- **Review:** at every Keycloak pin change, and at the latest before the
  DEMO [cutover](../deployment/cutover.md).

There are no NuGet exceptions (no `NuGetAuditSuppress` entry).

## Rust exceptions (history)

The Rust code was removed from the repository. Its `cargo deny` exceptions for
the unmaintained `chrono` (RUSTSEC-2026-0543) and `humantime`
(RUSTSEC-2026-0542) crates are documented at
`213da57:docs/security/dependency-advisories.md`. The Rust image is no longer
deployable: the Rust compatibility layer was retired
([cutover](../deployment/cutover.md#retiring-the-rust-compatibility-layer)).

## Procedure

Before an exception is added or removed:

1. Run `task verify:deps` (NuGet) or scan the image with Grype, and find the
   dependency chain (`dotnet nuget why Vietstar.slnx <package>` for NuGet).
2. Record the finding, risk, blocker and review date here.
3. Reference this page from the suppression (`NuGetAuditSuppress` item or the
   workflow's scan settings).

Remove an exception as soon as the finding no longer appears.
