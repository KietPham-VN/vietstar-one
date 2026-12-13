terraform {
  required_providers {
    docker = {
      source = "kreuzwerker/docker"
    }
  }
}

locals {
  # Pinned in one place: infra/config/images.json (task check:architecture
  # verifies the copies that cannot read it).
  images = jsondecode(file("${path.module}/../../../config/images.json"))
}

resource "docker_image" "this" {
  name         = local.images.caddy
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
  # A fixed address needs network_mode "bridge": the provider then detaches
  # the default bridge before the first start and attaches the network with
  # its IPAM settings (with the network itself as network_mode they are
  # silently ignored).
  network_mode = var.ipv4_address == null ? var.network_name : "bridge"

  networks_advanced {
    name         = var.network_name
    ipv4_address = var.ipv4_address
  }

  ports {
    internal = 8080
    external = var.host_port
    ip       = var.host_ip
  }

  upload {
    file = "/etc/caddy/Caddyfile"
    # Normalized line endings: changed content forces a new container.
    content = replace(coalesce(var.caddyfile, templatefile("${path.module}/../../../config/caddy/Caddyfile.tftpl", {
      allowed_hosts = join(" ", distinct(["localhost", "127.0.0.1", var.host_ip]))
      native_routes = var.native_routes
    })), "\r\n", "\n")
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
