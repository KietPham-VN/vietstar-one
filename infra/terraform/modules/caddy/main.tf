locals {
  # Pinned in one place: infra/config/images.json (task check:architecture
  # verifies the copies that cannot read it).
  images = jsondecode(file("${path.module}/../../../config/images.json"))

  # Normalized line endings: changed content forces a new container.
  caddyfile = replace(coalesce(var.caddyfile, templatefile("${path.module}/../../../config/caddy/Caddyfile.tftpl", {
    allowed_hosts = join(" ", distinct(["localhost", "127.0.0.1", var.host_ip]))
    native_routes = var.native_routes
  })), "\r\n", "\n")
}

resource "docker_image" "this" {
  name         = local.images.caddy
  keep_locally = true
}

resource "docker_container" "this" {
  name        = "${var.name_prefix}-caddy"
  image       = docker_image.this.image_id
  start       = true
  must_run    = false
  restart     = "unless-stopped"
  memory      = var.memory
  memory_swap = var.memory * 2
  cpus        = var.cpus
  user        = "1000:1000"
  wait        = true
  # Longer than the Caddyfile's grace_period, so requests in flight finish.
  stop_timeout = 35
  # A fixed address needs network_mode "bridge": the provider then detaches
  # the default bridge before the first start and attaches the network with
  # its IPAM settings (with the network itself as network_mode they are
  # silently ignored).
  network_mode = var.ipv4_address == null && var.container_runtime != "podman" ? var.network_name : "bridge"

  networks_advanced {
    name         = var.network_name
    ipv4_address = var.ipv4_address
    aliases      = var.aliases
  }

  dynamic "ports" {
    for_each = var.host_port == null ? [] : [var.host_port]
    content {
      internal = 8080
      external = ports.value
      ip       = var.host_ip
    }
  }

  # The preview listener: the slot a blue-green deploy validates before the switch.
  dynamic "ports" {
    for_each = var.preview_port == null ? [] : [var.preview_port]
    content {
      internal = 8081
      external = ports.value
      ip       = var.host_ip
    }
  }

  # The routing files, read on every request and replaced atomically by the
  # deploy (docs/deployment/blue-green.md); the directory, so a replaced file is seen.
  dynamic "mounts" {
    for_each = var.live_directory == null || var.container_runtime == "podman" ? [] : [var.live_directory]
    content {
      type      = "bind"
      source    = mounts.value
      target    = "/etc/caddy/live"
      read_only = true
    }
  }

  # Podman's compatibility API does not read back structured mounts (ADR 0017).
  dynamic "volumes" {
    for_each = var.live_directory != null && var.container_runtime == "podman" ? [var.live_directory] : []
    content {
      host_path      = volumes.value
      container_path = "/etc/caddy/live"
      read_only      = true
    }
  }

  upload {
    file    = "/etc/caddy/Caddyfile"
    content = local.caddyfile
  }

  healthcheck {
    test         = ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/healthz"]
    interval     = "5s"
    timeout      = "2s"
    retries      = 5
    start_period = "5s"
  }

  log_driver = var.container_runtime == "podman" ? "journald" : "local"
  log_opts   = var.container_runtime == "podman" ? null : { max-size = "5m", max-file = "2" }

  dynamic "labels" {
    for_each = merge(var.labels, { "io.vietstar-one.role" = "caddy" })
    content {
      label = labels.key
      value = labels.value
    }
  }
}
