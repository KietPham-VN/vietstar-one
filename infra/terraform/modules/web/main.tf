# The Angular server-side renderer (docker/web.Dockerfile): hashed browser
# assets and rendered pages. It reads catalog data from the backend over the
# internal network; it holds no credentials.
#
# One renderer per deployment slot (vietstar-docs:blue-green), named and
# aliased after it, each reading from its own slot's server.
resource "docker_image" "web" {
  for_each     = toset([for slot in var.slots : slot.image])
  name         = each.key
  keep_locally = true
}

# Off without it: the website then asks its visitors nothing and has nothing of Google.
locals {
  analytics_env = var.analytics_measurement_id == null ? [] : ["VIETSTAR_ANALYTICS_ID=${var.analytics_measurement_id}"]
}

resource "docker_container" "web" {
  for_each     = var.slots
  name         = "${var.name_prefix}-web-${each.key}"
  image        = docker_image.web[each.value.image].image_id
  start        = true
  must_run     = false
  restart      = "unless-stopped"
  memory       = var.memory
  memory_swap  = var.memory
  cpus         = var.cpus
  stop_timeout = 15
  # "bridge" with the network in networks_advanced: with the network itself as
  # network_mode the provider silently drops the alias the edge and the backend use.
  network_mode = "bridge"

  # Hardening: nothing in the image is writable, no Linux capabilities.
  user      = "65532:65532"
  read_only = true
  capabilities { drop = var.capabilities_to_drop }
  security_opts = [var.container_runtime == "podman" ? "no-new-privileges" : "no-new-privileges:true"]
  tmpfs         = { "/tmp" = "rw,noexec,nosuid,nodev,size=16m${var.container_runtime == "podman" ? ",rprivate,tmpcopyup" : ""}" }

  env = concat([
    "NODE_ENV=production",
    "PORT=4000",
    "VIETSTAR_PUBLIC_URL=${var.public_url}",
    "VIETSTAR_API_INTERNAL_URL=${each.value.api_internal_url}",
    # Bounded heap: the container limit, not the host, sizes V8.
    "NODE_OPTIONS=--max-old-space-size=${floor(var.memory * 0.75)}",
    # Off without it: the pages then measure nothing and load no code for it.
  ], var.browser_telemetry_sample == null ? [] : ["VIETSTAR_BROWSER_TELEMETRY_SAMPLE=${var.browser_telemetry_sample}"], local.analytics_env)

  networks_advanced {
    name    = var.network_name
    aliases = ["web-${each.key}"]
  }

  healthcheck {
    test         = ["CMD", "/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:4000/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
    interval     = "10s"
    timeout      = "4s"
    retries      = 3
    start_period = "15s"
    # Probed every second while starting: healthy when ready, not at the first 10 s interval.
    start_interval = var.container_runtime == "podman" ? null : "1s"
  }

  log_driver = var.container_runtime == "podman" ? "journald" : "local"
  log_opts   = var.container_runtime == "podman" ? null : { max-size = "10m", max-file = "3" }

  dynamic "labels" {
    for_each = merge(var.labels, { "io.vietstar-one.role" = "web", "io.vietstar-one.slot" = each.key })
    content {
      label = labels.key
      value = labels.value
    }
  }
}

output "container_names" {
  description = "Renderer container names by slot."
  value       = { for slot, container in docker_container.web : slot => container.name }
}
