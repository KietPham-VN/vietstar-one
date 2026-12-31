# syntax=docker/dockerfile:1.12
#
# Vietstar One Keycloak image: Keycloak 26.8.3, pre-built (`kc.sh build`) for
# PostgreSQL under the /auth context path, with the Vietstar login and email
# theme (apps/keycloak-theme, Keycloakify Angular) as a versioned provider JAR.
# The theme changes presentation only; no Keycloak code is modified.
#
#   docker buildx build -f docker/keycloak.Dockerfile --build-arg VERSION=<semver> \
#     --build-arg REVISION=<sha> --build-arg CREATED=<rfc3339> -t vietstar-keycloak:<sha> .
#
# Runtime configuration (hostname, database URL, credentials) is passed at
# start: plain settings as KC_* variables, secrets through a keystore or the
# documented options read from files, never as image layers or arguments.
# Base images are pinned by digest; bump them deliberately. Java and Maven match
# mise.toml; Bun matches infra/config/images.json; Node matches mise.toml.
ARG KEYCLOAK_IMAGE=quay.io/keycloak/keycloak:26.8.3@sha256:d4b6ba7b426d96b94d4b47d631d6eaa435c86a4857785491522aec92c51bc222
ARG MAVEN_IMAGE=docker.io/library/maven:3.9.16-eclipse-temurin-21@sha256:99e61abcff91a9b1333463bd8451fb18495d6eba9250ac66a338b518f8278320
ARG NODE_IMAGE=docker.io/library/node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
ARG BUN_IMAGE=docker.io/oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643

FROM ${MAVEN_IMAGE} AS maven
FROM ${BUN_IMAGE} AS bun

# The theme JAR: Angular production build, then `keycloakify build` (Maven).
# Node's image with the pinned JDK and Maven copied in: no package installs.
FROM ${NODE_IMAGE} AS theme
COPY --from=maven /opt/java/openjdk /opt/java/openjdk
COPY --from=maven /usr/share/maven /usr/share/maven
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
ENV JAVA_HOME=/opt/java/openjdk \
    MAVEN_HOME=/usr/share/maven \
    PATH=/opt/java/openjdk/bin:/usr/share/maven/bin:$PATH
ENV CI=true NG_CLI_ANALYTICS=false
WORKDIR /src/apps/keycloak-theme
COPY apps/keycloak-theme/package.json apps/keycloak-theme/bun.lock ./
RUN --mount=type=cache,id=bun,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --ignore-scripts
COPY apps/keycloak-theme ./
COPY packages/design-tokens/generated/tokens.css /src/packages/design-tokens/generated/tokens.css
RUN --mount=type=cache,id=maven,target=/root/.m2 \
    node scripts/build-theme.mjs \
    && test -f dist_keycloak/vietstar-keycloak-theme-*.jar

# Build-time options are fixed here; `start --optimized` refuses a mismatch.
FROM ${KEYCLOAK_IMAGE} AS build
COPY --from=theme --chown=1000:0 /src/apps/keycloak-theme/dist_keycloak/vietstar-keycloak-theme-*.jar /opt/keycloak/providers/
ENV KC_DB=postgres \
    KC_HTTP_RELATIVE_PATH=/auth \
    KC_HEALTH_ENABLED=true \
    KC_METRICS_ENABLED=false
RUN /opt/keycloak/bin/kc.sh build

FROM ${KEYCLOAK_IMAGE}
ARG VERSION=0.1.0
ARG REVISION=unknown
ARG CREATED=1970-01-01T00:00:00Z
LABEL org.opencontainers.image.title="Vietstar One Keycloak" \
      org.opencontainers.image.description="Keycloak 26.8.3 with the Vietstar One login and email theme" \
      org.opencontainers.image.source="https://github.com/VietstarCoffee/vietstar-one" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}" \
      org.opencontainers.image.created="${CREATED}"
COPY --from=build /opt/keycloak/ /opt/keycloak/
# One node: a local cache (a run-time option), no JGroups cluster.
ENV KC_CACHE=local
# The management interface (health) listens on 9000 and is never published.
# Start with the credentials in a mounted, owner-only file (a documented option):
#   kc.sh --config-file=/run/secrets/keycloak.conf start --optimized
# The JVM sizes its heap from the container memory limit: always set one.
EXPOSE 8080 9000
USER 1000
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
CMD ["start", "--optimized"]
