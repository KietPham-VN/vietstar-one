locals {
  # Pinned in one place: infra/config/images.json (task check:architecture
  # verifies the copies that cannot read it).
  images = jsondecode(file("${path.module}/../../../config/images.json"))
}

resource "docker_image" "mailpit" {
  name         = local.images.mailpit
  keep_locally = true
}

resource "docker_container" "mailpit" {
  name         = "${var.name_prefix}-mailpit"
  image        = docker_image.mailpit.image_id
  restart      = "unless-stopped"
  start        = true
  must_run     = false
  memory       = 128
  memory_swap  = 256
  wait         = true
  wait_timeout = 60
  log_driver   = var.container_runtime == "podman" ? "journald" : "local"
  log_opts     = var.container_runtime == "podman" ? null : { max-size = "10m", max-file = "3" }
  network_mode = var.container_runtime == "podman" ? "bridge" : var.network_name

  env = [
    "MP_MAX_MESSAGES=100",
    "MP_DISABLE_VERSION_CHECK=true",
  ]

  networks_advanced {
    name    = var.network_name
    aliases = ["mailpit"]
  }

  ports {
    internal = 1025
    external = var.smtp_port
    ip       = var.host_ip
  }

  ports {
    internal = 8025
    external = var.web_port
    ip       = var.host_ip
  }

  healthcheck {
    test           = ["CMD", "/mailpit", "readyz"]
    interval       = "10s"
    timeout        = "5s"
    retries        = 5
    start_period   = "5s"
    start_interval = var.container_runtime == "podman" ? null : "1s"
  }

  dynamic "labels" {
    for_each = merge(var.labels, { "io.vietstar-one.role" = "mailpit" })
    content {
      label = labels.key
      value = labels.value
    }
  }
}

output "container_name" {
  value = docker_container.mailpit.name
}
