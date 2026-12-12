resource "docker_image" "garage" {
  name         = "dxflrs/garage:v2.6.0"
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
  name           = "${var.name_prefix}-garage"
  image          = docker_image.garage.image_id
  command        = ["/garage", "server", "--single-node"]
  restart        = "unless-stopped"
  start          = true
  must_run       = false
  memory         = 192
  memory_swap    = 384
  stop_timeout   = 30
  wait           = true
  wait_timeout   = 60
  log_driver     = "local"
  log_opts       = { max-size = "10m", max-file = "3" }
  network_mode   = var.network_name
  remove_volumes = false

  env = [
    "GARAGE_RPC_SECRET=${var.rpc_secret}",
    "GARAGE_ADMIN_TOKEN=${var.admin_token}",
    "NO_COLOR=1",
  ]

  # Uploaded content forces a new container when it changes, so line endings
  # are normalized: a Windows checkout must not recreate the container.
  upload {
    file    = "/etc/garage.toml"
    content = replace(file("${path.module}/../../../config/garage/garage.toml"), "\r\n", "\n")
  }

  dynamic "mounts" {
    for_each = docker_volume.garage
    content {
      type   = "volume"
      source = mounts.value.name
      target = "/var/lib/garage/${mounts.key}"
    }
  }

  networks_advanced {
    name    = var.network_name
    aliases = ["garage"]
  }

  ports {
    internal = 3900
    external = var.host_port
    ip       = var.host_ip
  }

  healthcheck {
    test         = ["CMD", "/garage", "json-api", "GetClusterHealth"]
    interval     = "5s"
    timeout      = "3s"
    retries      = 10
    start_period = "5s"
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
