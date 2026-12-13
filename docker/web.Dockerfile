# syntax=docker/dockerfile:1.12
#
# Vietstar One web image: the Angular 22 server-side renderer (apps/web-ng)
# on distroless Node.js 26, no shell or package manager, non-root (65532).
# The renderer serves the hashed browser build and renders pages; robots,
# sitemaps, /media, /api and gRPC-Web are served by the backend behind Caddy.
#
#   docker buildx build -f docker/web.Dockerfile --build-arg VERSION=<semver> \
#     --build-arg REVISION=<sha> --build-arg CREATED=<rfc3339> -t vietstar-web:<sha> .
#
# Base images are pinned by digest; bump them deliberately. Bun matches
# infra/config/images.json and mise.toml; Node matches mise.toml.
ARG BUN_IMAGE=oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643
ARG NODE_IMAGE=node:26.15.0-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818
ARG RUNTIME_IMAGE=gcr.io/distroless/nodejs26-debian13:nonroot@sha256:98f3e55809fbef854a14bbcfc7a83e70906ff818643b60ff1c997a1c9ff49ac9

FROM ${BUN_IMAGE} AS bun

FROM ${NODE_IMAGE} AS build
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
ENV CI=true NG_CLI_ANALYTICS=false
WORKDIR /src
# Workspace manifests first: the install is cached until a dependency changes.
COPY package.json bun.lock ./
COPY apps/web/package.json apps/web/
COPY apps/web-ng/package.json apps/web-ng/
COPY packages/api-client/package.json packages/api-client/
COPY packages/design-tokens/package.json packages/design-tokens/
COPY packages/ui/package.json packages/ui/
RUN --mount=type=cache,id=bun,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --ignore-scripts
COPY tsconfig*.json vite.config.ts ./
COPY packages packages
COPY apps/web-ng apps/web-ng
# The production build enforces the bundle budgets in angular.json.
RUN cd apps/web-ng && bun run build --configuration production \
    && bun run check:bundle \
    && chmod -R a=rX,u+w dist/web-ng

FROM ${RUNTIME_IMAGE}
ARG VERSION=0.1.0
ARG REVISION=unknown
ARG CREATED=1970-01-01T00:00:00Z
LABEL org.opencontainers.image.title="Vietstar One web" \
      org.opencontainers.image.description="Vietstar One Angular server-side renderer" \
      org.opencontainers.image.source="https://github.com/KietPham-VN/vietstar-one" \
      org.opencontainers.image.licenses="LicenseRef-Proprietary" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}" \
      org.opencontainers.image.created="${CREATED}"
WORKDIR /app
# Root-owned and read-only for the application user. The server bundle
# includes its dependencies; no node_modules are needed at run time.
COPY --from=build --chown=0:0 /src/apps/web-ng/dist/web-ng/ /app/
ENV NODE_ENV=production \
    PORT=4000 \
    VIETSTAR_API_INTERNAL_URL=http://server:8000
USER 65532:65532
EXPOSE 4000
STOPSIGNAL SIGTERM
# The distroless image runs node; the renderer's entry point is its argument.
CMD ["/app/server/server.mjs"]
