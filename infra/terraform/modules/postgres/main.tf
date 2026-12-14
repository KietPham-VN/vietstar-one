locals {
  # Pinned in one place: infra/config/images.json (task check:architecture
  # verifies the copies that cannot read it).
  images = jsondecode(file("${path.module}/../../../config/images.json"))
}

resource "docker_image" "postgres" {
  name         = local.images.postgres
  keep_locally = true
}

resource "docker_volume" "data" {
  name = "${var.name_prefix}-postgres-data"

  # Holds the only copy of local data: Terraform refuses any plan that would
  # destroy or replace it. Removal is an owner-only procedure, see
  # docs/infrastructure/backup-and-recovery.md.
  lifecycle {
    prevent_destroy = true
  }

  dynamic "labels" {
    for_each = var.labels
    content {
      label = labels.key
      value = labels.value
    }
  }
}

resource "docker_container" "postgres" {
  name  = "${var.name_prefix}-postgres"
  image = docker_image.postgres.image_id
  start = true
  # Local operations start owned containers and preserve intentional stops.
  must_run       = false
  restart        = "unless-stopped"
  memory         = var.memory
  memory_swap    = var.memory * 2
  shm_size       = 64
  stop_timeout   = 60
  wait           = true
  wait_timeout   = 90
  log_driver     = "local"
  log_opts       = { max-size = "10m", max-file = "3" }
  network_mode   = var.network_name
  remove_volumes = false

  env = [
    "POSTGRES_DB=${var.database}",
    "POSTGRES_USER=${var.user}",
    "POSTGRES_PASSWORD_FILE=/run/secrets/postgres_password",
    "POSTGRES_INITDB_ARGS=--encoding=UTF8 --locale=C.UTF-8 --auth-host=scram-sha-256",
    "POSTGRES_HOST_AUTH_METHOD=scram-sha-256",
  ]

  command = [
    "postgres",
    "-c", "shared_buffers=64MB",
    "-c", "max_connections=${var.max_connections}",
    "-c", "work_mem=2MB",
    "-c", "maintenance_work_mem=32MB",
  ]

  mounts {
    type   = "volume"
    source = docker_volume.data.name
    target = "/var/lib/postgresql/data"
  }

  mounts {
    type      = "bind"
    source    = var.secret_directory
    target    = "/run/secrets"
    read_only = true
  }

  # Keycloak's own role and database, created with a new data directory only
  # (initdb scripts never run against existing data). The password is read
  # inside psql from the mounted file: never an argument or variable.
  dynamic "upload" {
    for_each = var.keycloak_database ? [1] : []
    content {
      file       = "/docker-entrypoint-initdb.d/20-keycloak.sh"
      executable = true
      content    = replace(file("${path.module}/keycloak-database.sh"), "\r\n", "\n")
    }
  }

  networks_advanced {
    name    = var.network_name
    aliases = ["postgres"]
  }

  dynamic "ports" {
    for_each = var.host_port == null ? [] : [var.host_port]
    content {
      internal = 5432
      external = ports.value
      ip       = var.host_ip
    }
  }

  healthcheck {
    test = [
      "CMD-SHELL",
      # Reads the mounted file inside the container: docker inspect shows the
      # command, never the password.
      "PGPASSWORD=\"$(cat \"$POSTGRES_PASSWORD_FILE\")\" psql -h 127.0.0.1 -U \"$POSTGRES_USER\" -d \"$POSTGRES_DB\" -v ON_ERROR_STOP=1 -qAtc 'SELECT 1' >/dev/null",
    ]
    interval     = "5s"
    timeout      = "3s"
    retries      = 10
    start_period = "10s"
  }

  dynamic "labels" {
    for_each = var.labels
    content {
      label = labels.key
      value = labels.value
    }
  }
}

output "container_name" {
  value = docker_container.postgres.name
}

output "volume_name" {
  value = docker_volume.data.name
}
