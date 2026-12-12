terraform {
  required_providers {
    docker = {
      source = "kreuzwerker/docker"
    }
  }
}

# Optional Cloudflare Tunnel connector for a future public website. Disabled
# unless a tunnel token is supplied; the tunnel, its ingress rules and DNS
# live in Cloudflare (see infra/terraform/environments/cloudflare-tunnel).
# The connector dials out to Cloudflare; nothing is published on the host.
resource "docker_image" "cloudflared" {
  name         = var.image
  keep_locally = true
}

resource "docker_container" "cloudflared" {
  name         = "${var.name_prefix}-cloudflared"
  image        = docker_image.cloudflared.image_id
  command      = ["tunnel", "--no-autoupdate", "run"]
  start        = true
  must_run     = false
  restart      = "unless-stopped"
  memory       = 64
  memory_swap  = 64
  network_mode = var.network_name
  read_only    = true
  user         = "65532:65532"
  capabilities { drop = ["ALL"] }
  security_opts = ["no-new-privileges:true"]

  # TUNNEL_TOKEN keeps the token out of the command line.
  env = ["TUNNEL_TOKEN=${var.tunnel_token}"]

  networks_advanced {
    name = var.network_name
  }

  log_driver = "local"
  log_opts   = { max-size = "5m", max-file = "2" }

  dynamic "labels" {
    for_each = merge(var.labels, { "io.vietstar-one.role" = "cloudflared" })
    content {
      label = labels.key
      value = labels.value
    }
  }
}
