terraform {
  required_providers {
    docker = {
      source = "kreuzwerker/docker"
    }
  }
}

resource "docker_image" "this" {
  name         = "caddy:2.11.9-alpine"
  keep_locally = true
}

resource "docker_container" "this" {
  name         = "${var.name_prefix}-caddy"
  image        = docker_image.this.image_id
  start        = true
  must_run     = false
  restart      = "unless-stopped"
  memory       = 64
  memory_swap  = 128
  cpus         = "0.25"
  user         = "1000:1000"
  wait         = true
  stop_timeout = 10
  network_mode = var.network_name

  networks_advanced {
    name = var.network_name
  }

  ports {
    internal = 8080
    external = var.host_port
    ip       = var.host_ip
  }

  upload {
    file = "/etc/caddy/Caddyfile"
    # Normalized line endings: changed content forces a new container.
    content = replace(templatefile("${path.module}/../../../config/caddy/Caddyfile.tftpl", {
      allowed_hosts = join(" ", distinct(["localhost", "127.0.0.1", var.host_ip]))
      native_routes = var.native_routes
    }), "\r\n", "\n")
  }

  healthcheck {
    test         = ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/healthz"]
    interval     = "5s"
    timeout      = "2s"
    retries      = 5
    start_period = "5s"
  }

  log_driver = "local"
  log_opts   = { max-size = "5m", max-file = "2" }

  dynamic "labels" {
    for_each = var.labels
    content {
      label = labels.key
      value = labels.value
    }
  }
}
