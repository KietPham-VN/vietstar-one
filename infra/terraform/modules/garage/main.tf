locals {
  # Pinned in one place: infra/config/images.json (task check:architecture
  # verifies the copies that cannot read it).
  images = jsondecode(file("${path.module}/../../../config/images.json"))
}

resource "docker_image" "garage" {
  name         = local.images.garage
  keep_locally = true
}

resource "docker_volume" "garage" {
  for_each = toset(["meta", "data"])
  name     = "${var.name_prefix}-garage-${each.key}"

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

resource "docker_container" "garage" {
  name         = "${var.name_prefix}-garage"
  image        = docker_image.garage.image_id
  command      = ["/garage", "server", "--single-node"]
  restart      = "unless-stopped"
  start        = true
  must_run     = false
  memory       = var.memory
  memory_swap  = var.memory * 2
  stop_timeout = 30
  wait         = true
  wait_timeout = 60
  log_driver   = var.container_runtime == "podman" ? "journald" : "local"
  log_opts     = var.container_runtime == "podman" ? null : { max-size = "10m", max-file = "3" }
  # Either its own endpoint on the network, or the network namespace of a
  # holder container shared with the application (S3 then on loopback).
  network_mode   = var.network_container == null ? (var.container_runtime == "podman" ? "bridge" : var.network_name) : "container:${var.network_container}"
  remove_volumes = false

  env = [
    "GARAGE_RPC_SECRET_FILE=/run/secrets/rpc_secret",
    "GARAGE_ADMIN_TOKEN_FILE=/run/secrets/admin_token",
    # Docker Desktop shows bind-mounted Windows files with mode 0777, which
    # Garage refuses by default. Access is enforced on the host (owner-only
    # ACL) and Garage is the only process in the container.
    "GARAGE_ALLOW_WORLD_READABLE_SECRETS=true",
    "NO_COLOR=1",
  ]

  # Uploaded content forces a new container when it changes, so line endings
  # are normalized: a Windows checkout must not recreate the container.
  upload {
    file    = "/etc/garage.toml"
    content = replace(file("${path.module}/../../../config/garage/garage.toml"), "\r\n", "\n")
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

  dynamic "mounts" {
    for_each = var.container_runtime == "podman" ? {} : docker_volume.garage
    content {
      type   = "volume"
      source = mounts.value.name
      target = "/var/lib/garage/${mounts.key}"
    }
  }

  dynamic "volumes" {
    for_each = var.container_runtime == "podman" ? docker_volume.garage : {}
    content {
      volume_name    = volumes.value.name
      container_path = "/var/lib/garage/${volumes.key}"
    }
  }

  dynamic "networks_advanced" {
    for_each = var.network_container == null ? [var.network_name] : []
    content {
      name    = networks_advanced.value
      aliases = ["garage"]
    }
  }

  # The S3 API is published on loopback for operators; null keeps it private
  # to the Docker network.
  dynamic "ports" {
    for_each = var.host_port == null || var.network_container != null ? [] : [var.host_port]
    content {
      internal = 3900
      external = ports.value
      ip       = var.host_ip
    }
  }

  healthcheck {
    test         = ["CMD", "/garage", "json-api", "GetClusterHealth"]
    interval     = "5s"
    timeout      = "3s"
    retries      = 10
    start_period = "5s"
  }

  dynamic "labels" {
    for_each = merge(var.labels, var.container_labels, { "io.vietstar-one.role" = "garage" })
    content {
      label = labels.key
      value = labels.value
    }
  }
}

output "container_name" {
  value = docker_container.garage.name
}

output "volume_names" {
  value = [for volume in docker_volume.garage : volume.name]
}

output "region" {
  value = "garage"
}

output "bucket" {
  value = "vietstar-assets"
}
