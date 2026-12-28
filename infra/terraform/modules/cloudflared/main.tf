# Optional Cloudflare Tunnel connector for a future public website. Disabled
# unless the DEMO secrets hold a tunnel token; the tunnel, its ingress rules
# and DNS live in Cloudflare (see infra/terraform/environments/cloudflare-tunnel).
# The connector dials out to Cloudflare; nothing is published on the host.
# The token is a file in the read-only /run/secrets mount: it never reaches
# Terraform, its state or the container's environment.
resource "docker_image" "cloudflared" {
  name         = var.image
  keep_locally = true
}

# Docker cannot change the mounts of an existing container.
resource "terraform_data" "secret_mount" {
  input = var.secret_directory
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
  capabilities { drop = var.capabilities_to_drop }
  security_opts = [var.container_runtime == "podman" ? "no-new-privileges" : "no-new-privileges:true"]

  env = ["TUNNEL_TOKEN_FILE=/run/secrets/tunnel_token"]

  dynamic "mounts" {
    for_each = var.container_runtime == "podman" ? [] : [1]
    content {
      type      = "bind"
      source    = var.secret_directory
      target    = "/run/secrets"
      read_only = true
    }
  }

  # Podman's compatibility API does not read back structured mounts (ADR 0017).
  dynamic "volumes" {
    for_each = var.container_runtime == "podman" ? [1] : []
    content {
      host_path      = var.secret_directory
      container_path = "/run/secrets"
      read_only      = true
    }
  }

  lifecycle {
    replace_triggered_by = [terraform_data.secret_mount]
  }

  networks_advanced {
    name = var.network_name
  }

  log_driver = var.container_runtime == "podman" ? "journald" : "local"
  log_opts   = var.container_runtime == "podman" ? null : { max-size = "5m", max-file = "2" }

  dynamic "labels" {
    for_each = merge(var.labels, { "io.vietstar-one.role" = "cloudflared" })
    content {
      label = labels.key
      value = labels.value
    }
  }
}
