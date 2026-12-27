locals {
  # Pinned in one place: infra/config/images.json (task check:architecture
  # verifies the copies that cannot read it).
  images = jsondecode(file("${path.module}/../../../config/images.json"))
  image  = coalesce(var.image, local.images.postgres)
  # postgres:<major>.<minor>-<variant>, optionally @sha256:<digest>.
  major = tonumber(regex("^postgres:([0-9]+)[.-]", local.image)[0])

  # Each major version keeps its cluster on its own volume: PostgreSQL 17 at the
  # root of <prefix>-postgres-data (PGDATA /var/lib/postgresql/data), 18 in
  # /var/lib/postgresql/18/docker on <prefix>-postgres-18-data, the image's own
  # layout. A new major version therefore starts on an empty volume, and the
  # previous one stays as it was: the copy to return to, removed only with the
  # owner's approval (docs/deployment/postgres-upgrade.md). The operator scripts
  # refuse a plan that changes the major version outside that procedure.
  volume = local.major >= 18 ? docker_volume.data_18 : docker_volume.data
  target = local.major >= 18 ? "/var/lib/postgresql" : "/var/lib/postgresql/data"
}

resource "docker_image" "postgres" {
  name         = local.image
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

# PostgreSQL 18's cluster. Created with every stack, so that returning to 17
# (var.image) and moving to 18 again never remove a volume.
resource "docker_volume" "data_18" {
  name = "${var.name_prefix}-postgres-18-data"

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
  log_driver     = var.container_runtime == "podman" ? "journald" : "local"
  log_opts       = var.container_runtime == "podman" ? null : { max-size = "10m", max-file = "3" }
  network_mode   = var.container_runtime == "podman" ? "bridge" : var.network_name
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

  dynamic "mounts" {
    for_each = var.container_runtime == "podman" ? [] : [1]
    content {
      type   = "volume"
      source = local.volume.name
      target = local.target
    }
  }

  dynamic "volumes" {
    for_each = var.container_runtime == "podman" ? [1] : []
    content {
      volume_name    = local.volume.name
      container_path = local.target
    }
  }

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
    for_each = merge(var.labels, var.container_labels, { "io.vietstar-one.role" = "postgres" })
    content {
      label = labels.key
      value = labels.value
    }
  }

  lifecycle {
    precondition {
      condition     = contains([17, 18], local.major)
      error_message = "PostgreSQL ${local.major} has no data volume in this module: add one (as for 18) and an upgrade procedure first."
    }
  }
}

output "container_name" {
  value = docker_container.postgres.name
}

# The volume of the running major version.
output "volume_name" {
  value = local.volume.name
}

output "major_version" {
  value = local.major
}
