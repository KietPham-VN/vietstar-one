# Third-party notices

Vietstar One is proprietary (see `LICENSE`). It uses the third-party components below, each under its own licence.
This list names the direct runtime dependencies at commit `2e9a638` (versions from `Directory.Packages.props`, the
`package.json` files and `infra/config/images.json`). Their transitive dependencies carry their own licences, which
are in each package and image. Before distributing the software or its images outside the owner's organisation,
generate a complete inventory (an SBOM) and include the licence texts it requires.

## Backend (.NET, NuGet packages of the shipped projects)

| Component | Version | Licence |
|---|---|---|
| Microsoft ASP.NET Core and Entity Framework Core (`Microsoft.AspNetCore.Authentication.OpenIdConnect`, `Microsoft.AspNetCore.DataProtection.EntityFrameworkCore`, `Microsoft.EntityFrameworkCore.Relational`, `Microsoft.EntityFrameworkCore.Design`, `Microsoft.Extensions.Hosting`, `Microsoft.Extensions.Logging.Console`) | 11.0.1 | MIT |
| Microsoft.Extensions.Http.Resilience (brings Polly: `Polly.Core`, `.Extensions`, `.RateLimiting` 8.7.0, BSD-3-Clause) | 11.1.0 | MIT |
| Npgsql, Npgsql.EntityFrameworkCore.PostgreSQL | 11.0.0 | PostgreSQL Licence |
| gRPC for .NET (`Grpc.AspNetCore`, `.Server`, `.Server.Reflection`, `.Web`, `.HealthChecks`, `Grpc.Net.Client`), `Grpc.Tools` (build only) | 2.85.0, 2.86.0 | Apache-2.0 |
| Google.Protobuf | 3.37.0 | BSD-3-Clause |
| Mediator (martinothamar/Mediator: `Mediator.Abstractions`, `Mediator.SourceGenerator`) | 3.0.2 | MIT |
| FluentValidation, FluentValidation.DependencyInjectionExtensions | 12.2.0 | Apache-2.0 |
| AWSSDK.S3 | 4.1.4.3 | Apache-2.0 |
| Magick.NET-Q8-AnyCPU (bundles the ImageMagick native library, ImageMagick Licence) | 15.1.2 | Apache-2.0 |

## Web application and Keycloak theme (npm packages)

| Component | Version | Licence |
|---|---|---|
| Angular (`@angular/core`, `common`, `compiler`, `forms`, `platform-browser`, `platform-server`, `router`, `ssr`, `cdk`) | 22.3.x | MIT |
| NG-ZORRO (`ng-zorro-antd`) and Ant Design icons (`@ant-design/icons-angular`) | 22.2.1, 22.1.1 | MIT |
| Connect (`@connectrpc/connect`, `connect-web`, `connect-node`) | 2.4.1 | Apache-2.0 |
| Protobuf-ES (`@bufbuild/protobuf`) | 2.17.0 | Apache-2.0 AND BSD-3-Clause |
| Lucide icons (`@lucide/angular`) | 1.91.0 | ISC |
| Express | 5.3.0 | MIT |
| RxJS | 7.8.2 | Apache-2.0 |
| tslib | 2.9.1 | 0BSD |
| web-vitals | 6.2.3 | Apache-2.0 |
| Keycloakify (`keycloakify`, `@keycloakify/angular`) | 11.16.4, 22.1.2 | MIT |
| Fonts: Be Vietnam Pro, Source Code Pro (`@fontsource/*`) | 5.3.x | SIL Open Font License 1.1 |

## Container images

The release images are built on, or run next to, these images. Each image also contains operating-system packages
under their own licences.

| Image | Used for | Licence |
|---|---|---|
| `mcr.microsoft.com/dotnet/aspnet` (Azure Linux distroless) | backend runtime | .NET: MIT; OS packages: their own |
| `gcr.io/distroless/nodejs26-debian13` | web runtime (Node.js) | Distroless: Apache-2.0; Node.js: MIT; Debian packages: their own |
| `quay.io/keycloak/keycloak` | identity provider (Vietstar theme added) | Apache-2.0 |
| `postgres` (Alpine) | database | PostgreSQL Licence |
| `dxflrs/garage` | object storage, run unmodified as a separate service | AGPL-3.0 |
| `caddy` (Alpine) | reverse proxy | Apache-2.0 |
| `axllent/mailpit` | test mailbox (verification and candidate stacks only) | MIT |
| `registry.k8s.io/pause` | network namespace holder | Apache-2.0 |
| `cloudflare/cloudflared` | tunnel connector (disabled) | Apache-2.0 |

Garage is used unmodified, as a separate network service. If it is ever modified, or offered to others as a service,
the AGPL-3.0 obligations for that component need review.
