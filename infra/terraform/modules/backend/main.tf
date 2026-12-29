# The .NET backend image (docker/backend.Dockerfile): vietstar-server and
# vietstar-worker from one commit. Every credential is a file in the read-only
# /run/secrets mount, read through the NAME_FILE form of its setting; nothing
# secret is in the environment, the command line or Terraform state.
#
# Blue-green (vietstar-docs:blue-green): one server per deployment slot,
# each from its own release, all in the pod's network namespace on the slot's
# own ports; one worker, from the active release (never two: the outbox and the
# media sweep run once).
resource "docker_image" "backend" {
  for_each     = toset(concat([for slot in var.slots : slot.image], [var.worker_image]))
  name         = each.key
  keep_locally = true
}

locals {
  realm_url = "${var.public_url}/auth/realms/${var.realm}"

  common_env = [
    "VIETSTAR_ENVIRONMENT=production",
    "DATABASE_URL_FILE=/run/secrets/database_url",
    "VIETSTAR_DATABASE_POOL_SIZE=${var.database_pool_size}",
    # The issuer as browsers see it; discovery, tokens, keys and the admin API over the internal network
    # (plain HTTP is accepted only to a container alias; Keycloak runs with hostname-backchannel-dynamic).
    "VIETSTAR_OIDC_AUTHORITY=${local.realm_url}",
    "VIETSTAR_KEYCLOAK_INTERNAL_URL=${var.keycloak_internal_url}/auth/",
  ]

  server_env = concat(local.common_env, [
    "VIETSTAR_PUBLIC_URL=${var.public_url}",
    "VIETSTAR_TRUSTED_ORIGINS=${var.public_url}",
    "VIETSTAR_TRUSTED_PROXIES=${join(",", var.trusted_proxies)}",
    "VIETSTAR_OIDC_CLIENT_ID=${var.oidc_client_id}",
    "VIETSTAR_OIDC_CLIENT_SECRET_FILE=/run/secrets/oidc_client_secret",
    "VIETSTAR_DATA_PROTECTION_KEY_FILE=/run/secrets/data_protection_key",
    "VIETSTAR_MEDIA_SWEEP=${var.media_sweep ? "1" : "0"}",
    "VIETSTAR_S3_ENDPOINT=${var.s3_endpoint}",
    "VIETSTAR_S3_BUCKET=${var.s3_bucket}",
    "VIETSTAR_S3_REGION=${var.s3_region}",
    "VIETSTAR_S3_ACCESS_KEY_ID_FILE=/run/secrets/s3_access_key_id",
    "VIETSTAR_S3_SECRET_ACCESS_KEY_FILE=/run/secrets/s3_secret_access_key",
  ])

  worker_env = concat(local.common_env, [
    "VIETSTAR_OUTBOX_RETENTION_HOURS=${var.outbox_retention_hours}",
    "VIETSTAR_KEYCLOAK_PROVISIONER_CLIENT_ID=${var.provisioner_client_id}",
    "VIETSTAR_KEYCLOAK_PROVISIONER_SECRET_FILE=/run/secrets/keycloak_provisioner_secret",
  ])

  # Metrics and traces go to the monitoring stack's collector when there is one
  # (vietstar-docs:monitoring). Without it the applications export nothing.
  telemetry_env = var.otlp_endpoint == null ? [] : ["OTEL_EXPORTER_OTLP_ENDPOINT=${var.otlp_endpoint}"]

  # The renderer has the same setting and tells the pages; without it the server does not accept their measurements.
  browser_telemetry_env = var.browser_telemetry_sample == null ? [] : ["VIETSTAR_BROWSER_TELEMETRY_SAMPLE=${var.browser_telemetry_sample}"]

  hardening = {
    user          = "1654:1654"
    security_opts = [var.container_runtime == "podman" ? "no-new-privileges" : "no-new-privileges:true"]
  }
}

# Docker cannot change the mounts of an existing container.
resource "terraform_data" "secret_mounts" {
  input = var.secret_directories
}

resource "docker_container" "server" {
  for_each     = var.slots
  name         = "${var.name_prefix}-server-${each.key}"
  image        = docker_image.backend[each.value.image].image_id
  command      = ["/app/vietstar-server"]
  start        = true
  must_run     = false
  restart      = "unless-stopped"
  memory       = var.server_memory
  memory_swap  = var.server_memory
  cpus         = var.server_cpus
  stop_timeout = 35
  wait         = true
  wait_timeout = 90
  # The pod's network namespace (as in DEMO): the pod holds the servers' fixed
  # address, and Garage in the same pod answers S3 on loopback, the only place
  # the server accepts plain HTTP for object storage. Slots differ by port.
  network_mode = "container:${var.pod_container}"

  user      = local.hardening.user
  read_only = true
  capabilities { drop = var.capabilities_to_drop }
  security_opts = local.hardening.security_opts
  tmpfs         = { "/tmp" = "rw,noexec,nosuid,nodev,size=64m${var.container_runtime == "podman" ? ",rprivate,tmpcopyup" : ""}" }

  env = concat(local.server_env, [
    "VIETSTAR_HTTP_ADDR=0.0.0.0:${each.value.http_port}",
    "VIETSTAR_GRPC_ADDR=0.0.0.0:${each.value.grpc_port}",
  ], local.browser_telemetry_env, local.telemetry_env, var.otlp_endpoint == null ? [] : ["OTEL_RESOURCE_ATTRIBUTES=service.instance.id=${each.key}"])

  dynamic "mounts" {
    for_each = var.container_runtime == "podman" ? [] : [1]
    content {
      type      = "bind"
      source    = var.secret_directories.server
      target    = "/run/secrets"
      read_only = true
    }
  }

  dynamic "volumes" {
    for_each = var.container_runtime == "podman" ? [1] : []
    content {
      host_path      = var.secret_directories.server
      container_path = "/run/secrets"
      read_only      = true
    }
  }

  lifecycle {
    replace_triggered_by = [terraform_data.secret_mounts]
  }

  healthcheck {
    test         = ["CMD", "/app/vietstar-server", "healthcheck"]
    interval     = "10s"
    timeout      = "4s"
    retries      = 3
    start_period = "20s"
    # Probed every second while starting, so a server that is ready in 2 s is healthy then, not at the first
    # 10 s interval.
    start_interval = var.container_runtime == "podman" ? null : "1s"
  }

  log_driver = var.container_runtime == "podman" ? "journald" : "local"
  log_opts   = var.container_runtime == "podman" ? null : { max-size = "10m", max-file = "3" }

  dynamic "labels" {
    for_each = merge(var.labels, { "io.vietstar-one.role" = "server", "io.vietstar-one.slot" = each.key })
    content {
      label = labels.key
      value = labels.value
    }
  }
}

resource "docker_container" "worker" {
  name         = "${var.name_prefix}-worker"
  image        = docker_image.backend[var.worker_image].image_id
  command      = ["/app/vietstar-worker"]
  start        = true
  must_run     = false
  restart      = "unless-stopped"
  memory       = var.worker_memory
  memory_swap  = var.worker_memory
  cpus         = var.worker_cpus
  stop_timeout = 35
  network_mode = var.container_runtime == "podman" ? "bridge" : var.network_name

  user      = local.hardening.user
  read_only = true
  capabilities { drop = var.capabilities_to_drop }
  security_opts = local.hardening.security_opts
  tmpfs         = { "/tmp" = "rw,noexec,nosuid,nodev,size=16m${var.container_runtime == "podman" ? ",rprivate,tmpcopyup" : ""}" }

  env = concat(local.worker_env, local.telemetry_env)

  dynamic "mounts" {
    for_each = var.container_runtime == "podman" ? [] : [1]
    content {
      type      = "bind"
      source    = var.secret_directories.worker
      target    = "/run/secrets"
      read_only = true
    }
  }

  dynamic "volumes" {
    for_each = var.container_runtime == "podman" ? [1] : []
    content {
      host_path      = var.secret_directories.worker
      container_path = "/run/secrets"
      read_only      = true
    }
  }

  lifecycle {
    replace_triggered_by = [terraform_data.secret_mounts]
  }

  networks_advanced {
    name = var.network_name
  }

  # No listener: a crash exits non-zero and the restart policy brings it back.
  healthcheck {
    test     = ["NONE"]
    interval = var.container_runtime == "podman" ? "30s" : null
    retries  = var.container_runtime == "podman" ? 3 : null
    timeout  = var.container_runtime == "podman" ? "30s" : null
  }

  log_driver = var.container_runtime == "podman" ? "journald" : "local"
  log_opts   = var.container_runtime == "podman" ? null : { max-size = "10m", max-file = "3" }

  dynamic "labels" {
    for_each = merge(var.labels, { "io.vietstar-one.role" = "worker" })
    content {
      label = labels.key
      value = labels.value
    }
  }
}

output "server_container_names" {
  description = "Server container names by slot."
  value       = { for slot, container in docker_container.server : slot => container.name }
}

output "worker_container_name" {
  value = docker_container.worker.name
}
