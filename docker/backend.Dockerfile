# syntax=docker/dockerfile:1.12
#
# Vietstar One backend image: vietstar-server, vietstar-worker and vietstar-admin
# (.NET 11, framework-dependent) on the distroless ASP.NET Core runtime (Azure
# Linux 3.0; the Ubuntu chiseled image carried a fixable high libc CVE): no shell,
# no package manager, non-root. The Angular web app and Keycloak have their own
# images (docker/web.Dockerfile, docker/keycloak.Dockerfile).
#
#   docker buildx build -f docker/backend.Dockerfile --build-arg VERSION=<label, e.g. sha-<commit>> \
#     --build-arg REVISION=<sha> --build-arg CREATED=<rfc3339> -t vietstar-backend:<sha> .
#
# Base images are pinned by digest; bump them deliberately.
ARG SDK_IMAGE=mcr.microsoft.com/dotnet/sdk:11.0.101@sha256:6a14ece77c00a311b43289dd63ba7ae5aec70242374648fb9c32e629a1434f7d
ARG RUNTIME_IMAGE=mcr.microsoft.com/dotnet/aspnet:11.0.1-azurelinux3.0-distroless@sha256:aeff876ba67f0c9dd42c85889b4c3ad0524d9ba2dc087a34a8ba21d9b091fd3c

FROM ${SDK_IMAGE} AS build
ENV DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    DOTNET_NOLOGO=1 \
    DOTNET_SKIP_FIRST_TIME_EXPERIENCE=1 \
    CI=true \
    NUGET_PACKAGES=/nuget/packages
WORKDIR /src
# Manifests and lock files first: restore is cached until a dependency changes.
# The packages live in the restore layer, not a cache mount: publish reads them
# in place, and a cached restore layer with an empty mount (a fresh CI runner)
# fails with NETSDK1064.
COPY global.json nuget.config Directory.Build.props Directory.Build.targets Directory.Packages.props Vietstar.slnx .editorconfig ./
COPY src/Vietstar.SharedKernel/*.csproj src/Vietstar.SharedKernel/packages.lock.json src/Vietstar.SharedKernel/
COPY src/Vietstar.Application/*.csproj src/Vietstar.Application/packages.lock.json src/Vietstar.Application/
COPY src/Vietstar.Database/*.csproj src/Vietstar.Database/packages.lock.json src/Vietstar.Database/
COPY src/Vietstar.Outbox/*.csproj src/Vietstar.Outbox/packages.lock.json src/Vietstar.Outbox/
COPY src/Vietstar.Contracts/*.csproj src/Vietstar.Contracts/packages.lock.json src/Vietstar.Contracts/
COPY src/Vietstar.Identity/*.csproj src/Vietstar.Identity/packages.lock.json src/Vietstar.Identity/
COPY src/Vietstar.Catalog/*.csproj src/Vietstar.Catalog/packages.lock.json src/Vietstar.Catalog/
COPY src/Vietstar.Operations/*.csproj src/Vietstar.Operations/packages.lock.json src/Vietstar.Operations/
COPY src/Vietstar.Migrations/*.csproj src/Vietstar.Migrations/packages.lock.json src/Vietstar.Migrations/
COPY src/Vietstar.Hosting/*.csproj src/Vietstar.Hosting/packages.lock.json src/Vietstar.Hosting/
COPY src/Vietstar.Transport.Grpc/*.csproj src/Vietstar.Transport.Grpc/packages.lock.json src/Vietstar.Transport.Grpc/
COPY src/Vietstar.Server/*.csproj src/Vietstar.Server/packages.lock.json src/Vietstar.Server/
COPY src/Vietstar.Worker/*.csproj src/Vietstar.Worker/packages.lock.json src/Vietstar.Worker/
COPY src/Vietstar.Admin/*.csproj src/Vietstar.Admin/packages.lock.json src/Vietstar.Admin/
RUN for project in Server Worker Admin; do \
      dotnet restore "src/Vietstar.$project/Vietstar.$project.csproj" --locked-mode -p:PublishReadyToRun=true || exit 1; \
    done
COPY contracts/proto contracts/proto
COPY src src
ARG VERSION=0.1.0
ARG TARGETARCH=amd64
# Compiled ahead of time (ReadyToRun) for the image's platform: otherwise the first calls after a start wait for the
# JIT compiler. All three hosts, since they share the assemblies in /out.
RUN case "$TARGETARCH" in amd64) rid=linux-x64 ;; arm64) rid=linux-arm64 ;; *) echo "unsupported $TARGETARCH"; exit 1 ;; esac \
    && for project in Server Worker Admin; do \
      dotnet publish "src/Vietstar.$project/Vietstar.$project.csproj" -c Release --no-restore \
        -r "$rid" --no-self-contained -p:PublishReadyToRun=true \
        -p:InformationalVersion="$VERSION" -p:DebugType=none -o /out || exit 1; \
    done \
    && rm -f /out/*.xml \
    && chmod -R a=rX,u+w /out

FROM ${RUNTIME_IMAGE}
ARG VERSION=0.1.0
ARG REVISION=unknown
ARG CREATED=1970-01-01T00:00:00Z
LABEL org.opencontainers.image.title="Vietstar One backend" \
      org.opencontainers.image.description="Vietstar One server, outbox worker and operator CLI (.NET)" \
      org.opencontainers.image.source="https://github.com/VietstarCoffee/vietstar-one" \
      org.opencontainers.image.licenses="LicenseRef-Proprietary" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}" \
      org.opencontainers.image.created="${CREATED}"
WORKDIR /app
# Root-owned and read-only for the application user.
COPY --from=build --chown=0:0 /out/ /app/
ENV VIETSTAR_ENVIRONMENT=production \
    VIETSTAR_HTTP_ADDR=0.0.0.0:8000 \
    VIETSTAR_GRPC_ADDR=0.0.0.0:50051 \
    ASPNETCORE_HTTP_PORTS= \
    DOTNET_gcServer=0 \
    DOTNET_GCHeapHardLimitPercent=0x4B
# The distroless image's non-root user (APP_UID 1654). Nothing in /app is writable by it.
USER 1654:1654
EXPOSE 8000 50051
STOPSIGNAL SIGTERM
# Override the command to run the worker or the admin CLI: ["/app/vietstar-worker"], ["/app/vietstar-admin", "migrate"].
# The base image runs "dotnet"; the apphosts are run directly instead.
ENTRYPOINT []
CMD ["/app/vietstar-server"]
