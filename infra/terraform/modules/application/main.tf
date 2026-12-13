# The release image: server, worker and operator CLI from one commit.
resource "docker_image" "release" {
  name         = var.image
  keep_locally = true
}

locals {
  # Pinned in one place: infra/config/images.json.
  images = jsondecode(file("${path.module}/../../../config/images.json"))

  # Secrets are files in /run/secrets (var.secret_directories), named by the
  # <NAME>_FILE form of each setting.
  # Settings both processes read.
  common_env = [
    "DATABASE_URL_FILE=/run/secrets/database_url",
    "RUST_LOG=${var.log_filter}",
    "VIETSTAR_ENVIRONMENT=production",
  ]

  server_env = concat(local.common_env, [
    "VIETSTAR_PUBLIC_URL=${var.public_url}",
    "VIETSTAR_TRUSTED_ORIGINS=${var.public_url}",
    "VIETSTAR_TRUSTED_PROXIES=${join(",", var.trusted_proxies)}",
    "VIETSTAR_HTTP_ADDR=0.0.0.0:8000",
    "VIETSTAR_GRPC_ADDR=0.0.0.0:50051",
    "VIETSTAR_WEB_DIST=/app/web",
    "VIETSTAR_DATABASE_POOL_SIZE=${var.database_pool_size}",
    "VIETSTAR_PASSWORD_HASH_CONCURRENCY=${var.password_hash_concurrency}",
    "VIETSTAR_MEDIA_SWEEP=${var.media_sweep ? "1" : "0"}",
    "VIETSTAR_S3_ENDPOINT=${var.s3_endpoint}",
    "VIETSTAR_S3_BUCKET=${var.s3_bucket}",
    "VIETSTAR_S3_REGION=${var.s3_region}",
    "VIETSTAR_S3_ACCESS_KEY_ID_FILE=/run/secrets/s3_access_key_id",
    "VIETSTAR_S3_SECRET_ACCESS_KEY_FILE=/run/secrets/s3_secret_access_key",
    ], var.mail_from == null ? [] : [
    "VIETSTAR_SMTP_URL_FILE=/run/secrets/smtp_url",
    "VIETSTAR_MAIL_FROM=${var.mail_from}",
    "VIETSTAR_APP_BASE_URL=${var.public_url}",
  ])

  worker_env = concat(local.common_env, [
    "VIETSTAR_OUTBOX_RETENTION_HOURS=${var.outbox_retention_hours}",
  ])
}

# Docker cannot change the mounts of an existing container, yet the provider
# plans a changed bind source as an in-place update that leaves the old mount
# in place. A new credential directory therefore recreates the containers.
resource "terraform_data" "secret_mounts" {
  input = var.secret_directories
}

resource "docker_container" "server" {
  name     = "${var.name_prefix}-server"
  image    = docker_image.release.image_id
  command  = ["/usr/local/bin/vietstar-server"]
  start    = true
  must_run = false
  restart  = "unless-stopped"
  memory   = var.server_memory
  # No swap beyond the limit: memory pressure surfaces as a restart, not a stall.
  memory_swap  = var.server_memory
  cpus         = var.server_cpus
  stop_timeout = 35
  wait         = true
  wait_timeout = 90
  # Shares the pod's network namespace: Garage answers on 127.0.0.1:3900 and
  # the pod holds the address Caddy proxies to.
  network_mode = "container:${var.pod_container}"

  # Hardening: nothing in the image is writable, no Linux capabilities, and
  # setuid binaries cannot raise privileges.
  user      = "65532:65532"
  read_only = true
  capabilities { drop = ["ALL"] }
  security_opts = ["no-new-privileges:true"]
  tmpfs         = { "/tmp" = "rw,noexec,nosuid,nodev,size=16m" }

  env = local.server_env

  mounts {
    type      = "bind"
    source    = var.secret_directories.server
    target    = "/run/secrets"
    read_only = true
  }

  lifecycle {
    replace_triggered_by = [terraform_data.secret_mounts]
  }

  healthcheck {
    test         = ["CMD", "/usr/local/bin/vietstar-server", "healthcheck"]
    interval     = "10s"
    timeout      = "4s"
    retries      = 3
    start_period = "20s"
  }

  log_driver = "local"
  log_opts   = { max-size = "10m", max-file = "3" }

  dynamic "labels" {
    for_each = merge(var.labels, { "io.vietstar-one.role" = "server" })
    content {
      label = labels.key
      value = labels.value
    }
  }
}

resource "docker_container" "worker" {
  name         = "${var.name_prefix}-worker"
  image        = docker_image.release.image_id
  command      = ["/usr/local/bin/vietstar-worker"]
  start        = true
  must_run     = false
  restart      = "unless-stopped"
  memory       = var.worker_memory
  memory_swap  = var.worker_memory
  cpus         = var.worker_cpus
  stop_timeout = 35
  # A fixed address needs network_mode "bridge": the provider then detaches
  # the default bridge before the first start and attaches the network with
  # its IPAM settings (with the network itself as network_mode they are
  # silently ignored).
  network_mode = "bridge"

  user      = "65532:65532"
  read_only = true
  capabilities { drop = ["ALL"] }
  security_opts = ["no-new-privileges:true"]

  env = local.worker_env

  mounts {
    type      = "bind"
    source    = var.secret_directories.worker
    target    = "/run/secrets"
    read_only = true
  }

  networks_advanced {
    name         = var.network_name
    ipv4_address = var.worker_ipv4
  }

  # The worker has no listener; a crash exits non-zero and the restart
  # policy brings it back. Image-level checks do not apply to it.
  lifecycle {
    replace_triggered_by = [terraform_data.secret_mounts]
  }

  healthcheck {
    test = ["NONE"]
  }

  log_driver = "local"
  log_opts   = { max-size = "10m", max-file = "3" }

  dynamic "labels" {
    for_each = merge(var.labels, { "io.vietstar-one.role" = "worker" })
    content {
      label = labels.key
      value = labels.value
    }
  }
}

# Verification instances only: a private mailbox for activation and reset
# links, in the pod so the server reaches its SMTP port on 127.0.0.1 (the
# only plain-SMTP target the server accepts). Its web UI is published by the
# pod on loopback. Never used by the real demo.
resource "docker_image" "mailpit" {
  count        = var.test_mailbox ? 1 : 0
  name         = local.images.mailpit
  keep_locally = true
}

resource "docker_container" "test_mailbox" {
  count        = var.test_mailbox ? 1 : 0
  name         = "${var.name_prefix}-test-mailbox"
  image        = docker_image.mailpit[0].image_id
  start        = true
  must_run     = false
  restart      = "unless-stopped"
  memory       = 64
  memory_swap  = 64
  network_mode = "container:${var.pod_container}"
  read_only    = false
  env = [
    "MP_SMTP_BIND_ADDR=127.0.0.1:1025",
    "MP_UI_BIND_ADDR=0.0.0.0:8025",
    "MP_MAX_MESSAGES=200",
  ]
  log_driver = "local"
  log_opts   = { max-size = "2m", max-file = "2" }

  dynamic "labels" {
    for_each = merge(var.labels, { "io.vietstar-one.role" = "test-mailbox" })
    content {
      label = labels.key
      value = labels.value
    }
  }
}
