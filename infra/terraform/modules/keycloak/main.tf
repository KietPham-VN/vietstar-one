# Keycloak with the Vietstar theme (docker/keycloak.Dockerfile), pre-built for
# PostgreSQL under /auth. Credentials (the database password) are only in
# keycloak.conf in the read-only secret mount, read
# with the documented --config-file option: never in the environment, the
# command line or Terraform state. The management port (health) is never
# published; Caddy blocks the admin console and the master realm.
resource "docker_image" "keycloak" {
  name         = var.image
  keep_locally = true
}

# Docker cannot change the mounts of an existing container.
resource "terraform_data" "secret_mount" {
  input = [var.secret_directory, var.realm_directory]
}

resource "docker_container" "keycloak" {
  name         = "${var.name_prefix}-keycloak"
  image        = docker_image.keycloak.image_id
  start        = true
  must_run     = false
  restart      = "unless-stopped"
  memory       = var.memory
  memory_swap  = var.memory
  cpus         = var.cpus
  stop_timeout = 30
  # "bridge" with the network in networks_advanced: with the network itself as
  # network_mode the provider silently drops the alias the edge and the backend use.
  network_mode = "bridge"

  user = "1000:0"
  capabilities { drop = var.capabilities_to_drop }
  security_opts = [var.container_runtime == "podman" ? "no-new-privileges" : "no-new-privileges:true"]

  command = concat(
    ["--config-file=/run/secrets/keycloak.conf", "start", "--optimized"],
    # Imported legacy Argon2id hashes keep their parameters: with Keycloak's
    # defaults every imported account would be rehashed at its next sign-in.
    [
      "--spi-password-hashing--argon2--memory=19456",
      "--spi-password-hashing--argon2--iterations=2",
      "--spi-password-hashing--argon2--parallelism=1",
    ],
    # Creates the realm from the rendered realm-as-code file when it does not
    # exist yet; an existing realm is never overwritten.
    var.realm_directory == null ? [] : ["--import-realm"],
  )

  env = [
    "KC_HOSTNAME=${var.public_url}/auth",
    # Back-channel endpoints (token, keys) follow the request host, so the server and worker
    # reach them on the internal network while the issuer stays the public URL.
    "KC_HOSTNAME_BACKCHANNEL_DYNAMIC=true",
    "KC_HTTP_ENABLED=true",
    "KC_PROXY_HEADERS=xforwarded",
    "KC_PROXY_TRUSTED_ADDRESSES=${join(",", var.trusted_proxies)}",
    "KC_DB_URL=jdbc:postgresql://${var.database_host}:5432/${var.database}",
    "KC_DB_USERNAME=${var.database_user}",
    "KC_DB_POOL_MAX_SIZE=${var.database_pool_size}",
    "KC_LOG_CONSOLE_OUTPUT=default",
    # The heap follows the container limit (Keycloak's default is 70 % of it).
    "JAVA_OPTS_KC_HEAP=-XX:MaxRAMPercentage=65 -XX:InitialRAMPercentage=25",
  ]

  dynamic "mounts" {
    for_each = var.container_runtime == "podman" ? [] : [1]
    content {
      type      = "bind"
      source    = var.secret_directory
      target    = "/run/secrets"
      read_only = true
    }
  }

  dynamic "volumes" {
    for_each = var.container_runtime == "podman" ? [1] : []
    content {
      host_path      = var.secret_directory
      container_path = "/run/secrets"
      read_only      = true
    }
  }

  # The rendered realm holds client secrets: an owner-only directory, read-only.
  dynamic "mounts" {
    for_each = var.realm_directory == null || var.container_runtime == "podman" ? [] : [var.realm_directory]
    content {
      type      = "bind"
      source    = mounts.value
      target    = "/opt/keycloak/data/import"
      read_only = true
    }
  }

  lifecycle {
    replace_triggered_by = [terraform_data.secret_mount]
  }

  dynamic "volumes" {
    for_each = var.realm_directory != null && var.container_runtime == "podman" ? [var.realm_directory] : []
    content {
      host_path      = volumes.value
      container_path = "/opt/keycloak/data/import"
      read_only      = true
    }
  }

  networks_advanced {
    name    = var.network_name
    aliases = ["keycloak"]
  }

  healthcheck {
    # The image has no curl or wget: bash's /dev/tcp asks the management port.
    test         = ["CMD-SHELL", "exec 3<>/dev/tcp/127.0.0.1/9000 && printf 'GET /auth/health/ready HTTP/1.0\\r\\n\\r\\n' >&3 && grep -q '\"UP\"' <&3"]
    interval     = "10s"
    timeout      = "5s"
    retries      = 6
    start_period = "90s"
    # Probed every 2 s while starting: healthy when ready, not at the next 10 s interval.
    start_interval = var.container_runtime == "podman" ? null : "2s"
  }

  log_driver = var.container_runtime == "podman" ? "journald" : "local"
  log_opts   = var.container_runtime == "podman" ? null : { max-size = "10m", max-file = "3" }

  dynamic "labels" {
    for_each = merge(var.labels, { "io.vietstar-one.role" = "keycloak" })
    content {
      label = labels.key
      value = labels.value
    }
  }
}

output "container_name" {
  value = docker_container.keycloak.name
}
