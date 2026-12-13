# syntax=docker/dockerfile:1.12
#
# Vietstar One release image: the server, the outbox worker and the operator
# CLI, with the production web build served by the server. One image per
# commit keeps the three binaries and the schema they expect in step.
#
# Build (the release workflow and `task demo:image:build` pass these):
#   docker buildx build --build-arg VERSION=<sha> --build-arg REVISION=<sha> \
#     --build-arg CREATED=<rfc3339> -t vietstar-one:<sha> .
#
# Base images are pinned by digest; bump them deliberately.
ARG BUN_IMAGE=oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643
ARG RUST_IMAGE=rust:1.100.1-slim-trixie@sha256:391b75c3f92c9be38199a8c5b93a4e05394f1b33e288aac99f327706f918a578
ARG RUNTIME_IMAGE=gcr.io/distroless/cc-debian13:nonroot@sha256:147226966a55b5d45e282d5c504872f2b0abcc2ef2a3a7eba44f8e175f872bdd

# --- Web: Bun with the frozen lockfile, output in apps/web/dist -------------
# The build is `tsc -b && vp build` (Vite+, Rolldown); with no Node in this
# image, Bun runs vp. Nothing from this stage but dist reaches the runtime.
FROM ${BUN_IMAGE} AS web
WORKDIR /src
# Manifests first, so dependency installation is cached across source edits.
COPY package.json bun.lock ./
COPY apps/web/package.json apps/web/package.json
COPY packages/api-client/package.json packages/api-client/package.json
COPY packages/ui/package.json packages/ui/package.json
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --ignore-scripts
COPY packages packages
COPY apps/web apps/web
RUN bun run --filter @vietstar/web build \
    && bun run --filter @vietstar/web check:bundle \
    && find apps/web/dist -type d -exec chmod 0555 {} + \
    && find apps/web/dist -type f -exec chmod 0444 {} +

# --- Rust: release binaries ---------------------------------------------------
FROM ${RUST_IMAGE} AS rust-base
# protoc for tonic-prost-build, the same release mise pins, checked by digest.
ARG PROTOC_VERSION=37.0
ADD --checksum=sha256:afa8f4004b4c8f446c03359258f6819d57bf061e6a92d5d52b42949a28c6ba88 \
    https://github.com/protocolbuffers/protobuf/releases/download/v${PROTOC_VERSION}/protoc-${PROTOC_VERSION}-linux-x86_64.zip \
    /tmp/protoc.zip
# cargo-chef splits dependency compilation into its own layer, so a source
# change reuses the cached dependencies (also from the CI layer cache).
ARG CARGO_CHEF_VERSION=0.1.78
ADD --checksum=sha256:70ef940ef90d04d122f0176fdb8d6c39069191b484a1eaa29b327370c2e1c3c0 \
    https://github.com/LukeMathWalker/cargo-chef/releases/download/v${CARGO_CHEF_VERSION}/cargo-chef-x86_64-unknown-linux-gnu.tar.xz \
    /tmp/cargo-chef.tar.xz
RUN apt-get update \
    && apt-get install --yes --no-install-recommends unzip xz-utils \
    && unzip -q /tmp/protoc.zip -d /usr/local bin/protoc 'include/*' \
    && tar -xJf /tmp/cargo-chef.tar.xz -C /tmp \
    && install -m 0755 /tmp/cargo-chef-x86_64-unknown-linux-gnu/cargo-chef /usr/local/cargo/bin/cargo-chef \
    && rm -rf /tmp/protoc.zip /tmp/cargo-chef* /var/lib/apt/lists/*
# The image's toolchain is the one rust-toolchain.toml pins; this stops
# rustup from fetching the components that file lists for development.
ENV RUSTUP_TOOLCHAIN=1.100.1 \
    CARGO_TERM_COLOR=never \
    PROTOC=/usr/local/bin/protoc
WORKDIR /src

FROM rust-base AS rust-sources
COPY Cargo.toml Cargo.lock ./
# Only the Rust members: a change to the web app must not invalidate this stage.
COPY apps/admin apps/admin
COPY apps/server apps/server
COPY apps/worker apps/worker
COPY crates crates
COPY contracts contracts

FROM rust-sources AS rust-plan
RUN cargo chef prepare --recipe-path /recipe.json

FROM rust-base AS rust
COPY --from=rust-plan /recipe.json /recipe.json
# Dependencies only; this layer changes when Cargo.lock or a manifest does.
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    cargo chef cook --release --locked --recipe-path /recipe.json \
        -p vietstar-server -p vietstar-worker -p vietstar-admin
COPY --from=rust-sources /src /src
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    cargo build --release --locked \
        -p vietstar-server -p vietstar-worker -p vietstar-admin \
    && mkdir -p /out \
    && install -m 0555 target/release/vietstar-server target/release/vietstar-worker target/release/vietstar-admin /out/

# --- Runtime: distroless glibc, no shell, no package manager, non-root -------
FROM ${RUNTIME_IMAGE}
ARG VERSION=dev
ARG REVISION=unknown
ARG CREATED=1970-01-01T00:00:00Z
LABEL org.opencontainers.image.title="Vietstar One" \
      org.opencontainers.image.description="Vietstar One server, outbox worker and operator CLI with the production web build" \
      org.opencontainers.image.source="https://github.com/KietPham-VN/vietstar-one" \
      org.opencontainers.image.licenses="LicenseRef-Proprietary" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}" \
      org.opencontainers.image.created="${CREATED}"
# Root-owned and read-only for the application user.
COPY --from=rust /out/ /usr/local/bin/
COPY --from=web /src/apps/web/dist /app/web
ENV VIETSTAR_ENVIRONMENT=production \
    VIETSTAR_WEB_DIST=/app/web \
    VIETSTAR_HTTP_ADDR=0.0.0.0:8000 \
    VIETSTAR_GRPC_ADDR=0.0.0.0:50051 \
    RUST_LOG=info
# 65532:65532 is distroless "nonroot". Nothing in the image is writable by it.
USER 65532:65532
EXPOSE 8000 50051
STOPSIGNAL SIGTERM
CMD ["/usr/local/bin/vietstar-server"]
