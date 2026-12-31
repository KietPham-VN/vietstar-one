# The Phase 05.6 migration candidate: the .NET backend, the Angular renderer
# and Keycloak on an isolated network, with synthetic credentials only. It
# mirrors the DEMO chain (TLS terminator -> edge Caddy -> services) on
# loopback: the TLS front stands in for Tailscale Serve and is the only peer
# the edge trusts for X-Forwarded-For. Nothing here touches DEV or DEMO.
locals {
  labels = {
    "io.vietstar-one.project"     = "vietstar-one"
    "io.vietstar-one.environment" = "candidate"
    "io.vietstar-one.instance"    = var.name_prefix
    "io.vietstar-one.purpose"     = "migration-candidate"
  }

  # Volumes and networks keep `labels` exactly: a label change replaces them. Containers add the owner and the
  # Docker Desktop group (vietstar-docs:docker-desktop-groups); each module adds its service as
  # io.vietstar-one.role. com.docker.compose.project is the only Compose label: never add Compose's own labels.
  # Docker Desktop group: vietstar-one-candidate, or vietstar-one-candidate-<suffix> for another candidate stack.
  group = replace(var.name_prefix, "vietstar-candidate", "vietstar-one-candidate")
  container_labels = merge(local.labels, {
    "io.vietstar-one.managed-by" = "terraform"
    "com.docker.compose.project" = local.group
  })

  images = jsondecode(file("${path.module}/../../../config/images.json"))

  public_url  = "https://${var.public_host}:${var.https_port}"
  public_host = var.public_host

  # Fixed addresses: the edge trusts only the TLS front; the server and
  # Keycloak trust only the edge.
  address = {
    # Fixed addresses stay above the dynamic ones Docker hands out from .2.
    tls    = cidrhost(var.subnet, 11)
    caddy  = cidrhost(var.subnet, 10)
    server = cidrhost(var.subnet, 20)
  }
}

module "network" {
  container_runtime = var.container_runtime
  source            = "../../modules/network"
  name_prefix       = var.name_prefix
  labels            = local.labels
  subnet            = var.subnet
}

module "postgres" {
  container_runtime = var.container_runtime
  source            = "../../modules/postgres"
  name_prefix       = var.name_prefix
  network_name      = module.network.name
  labels            = local.labels
  container_labels  = local.container_labels
  host_ip           = "127.0.0.1"
  host_port         = null
  database          = var.postgres_database
  user              = var.postgres_user
  secret_directory  = var.secret_directories.postgres
  keycloak_database = true
  # Application pool, Keycloak's pool, the worker and operator margin.
  max_connections = 50
}

# The pod: holds the server's fixed address (alias "app"); Garage joins it so S3
# is on the server's loopback (as in DEMO). The candidate runs one deployment
# slot, blue; DEMO switches between blue and green (vietstar-docs:blue-green).
resource "docker_image" "pause" {
  name         = local.images.pause
  keep_locally = true
}

resource "docker_container" "pod" {
  name          = "${var.name_prefix}-app"
  image         = docker_image.pause.image_id
  start         = true
  must_run      = true
  restart       = "unless-stopped"
  memory        = 16
  memory_swap   = 16
  network_mode  = "bridge"
  read_only     = true
  user          = "65535:65535"
  security_opts = [var.container_runtime == "podman" ? "no-new-privileges" : "no-new-privileges:true"]
  capabilities { drop = var.capabilities_to_drop }

  networks_advanced {
    name         = module.network.name
    ipv4_address = local.address.server
    aliases      = ["app"]
  }

  log_driver = var.container_runtime == "podman" ? "journald" : "local"
  log_opts   = var.container_runtime == "podman" ? null : { max-size = "1m", max-file = "2" }

  dynamic "labels" {
    for_each = merge(local.container_labels, { "io.vietstar-one.role" = "pod" })
    content {
      label = labels.key
      value = labels.value
    }
  }
}

module "garage" {
  container_runtime = var.container_runtime
  source            = "../../modules/garage"
  name_prefix       = var.name_prefix
  network_name      = module.network.name
  labels            = local.labels
  container_labels  = local.container_labels
  host_ip           = "127.0.0.1"
  host_port         = null
  secret_directory  = var.secret_directories.garage
  network_container = docker_container.pod.id
}

module "mailpit" {
  container_runtime = var.container_runtime
  source            = "../../modules/mailpit"
  name_prefix       = var.name_prefix
  network_name      = module.network.name
  labels            = local.container_labels
  host_ip           = "127.0.0.1"
  smtp_port         = var.mailpit_smtp_port
  web_port          = var.mailpit_web_port
}

module "keycloak" {
  capabilities_to_drop = var.capabilities_to_drop
  container_runtime    = var.container_runtime
  source               = "../../modules/keycloak"
  name_prefix          = var.name_prefix
  network_name         = module.network.name
  labels               = local.container_labels
  image                = var.images.keycloak
  public_url           = local.public_url
  trusted_proxies      = ["${local.address.caddy}/32"]
  database_host        = "${var.name_prefix}-postgres"
  secret_directory     = var.secret_directories.keycloak
  realm_directory      = var.secret_directories.realm

  depends_on = [module.postgres]
}

module "backend" {
  capabilities_to_drop  = var.capabilities_to_drop
  container_runtime     = var.container_runtime
  source                = "../../modules/backend"
  name_prefix           = var.name_prefix
  network_name          = module.network.name
  labels                = local.container_labels
  slots                 = { blue = { image = var.images.backend, http_port = 8001, grpc_port = 50051 } }
  worker_image          = var.images.backend
  pod_container         = docker_container.pod.id
  public_url            = local.public_url
  trusted_proxies       = ["${local.address.caddy}/32"]
  keycloak_internal_url = "http://keycloak:8080"
  s3_bucket             = module.garage.bucket
  s3_region             = module.garage.region
  secret_directories    = { server = var.secret_directories.server, worker = var.secret_directories.worker }
  otlp_endpoint         = var.otlp_endpoint

  browser_telemetry_sample = var.browser_telemetry_sample

  depends_on = [module.postgres, module.garage, module.keycloak]
}

module "web" {
  capabilities_to_drop = var.capabilities_to_drop
  container_runtime    = var.container_runtime
  source               = "../../modules/web"
  name_prefix          = var.name_prefix
  network_name         = module.network.name
  labels               = local.container_labels
  slots                = { blue = { image = var.images.web, api_internal_url = "http://app:8001" } }
  public_url           = local.public_url

  browser_telemetry_sample = var.browser_telemetry_sample
  analytics_measurement_id = var.analytics_measurement_id
}

module "caddy" {
  container_runtime = var.container_runtime
  source            = "../../modules/caddy"
  name_prefix       = var.name_prefix
  network_name      = module.network.name
  labels            = local.container_labels
  host_ip           = "127.0.0.1"
  host_port         = null # reached through the TLS front only
  memory            = var.edge_memory
  cpus              = var.edge_cpus
  ipv4_address      = local.address.caddy
  # Keycloak's back-channel logout (http://server:8000) goes through the edge, as in DEMO.
  aliases = ["server"]
  caddyfile = templatefile("${path.module}/../../../config/caddy/Caddyfile.candidate.tftpl", {
    # One slot, never switched.
    slots = [{ name = "blue", server = "app:8001", web = "web-blue:4000" }]
    live  = "blue"
    sites = [{ port = 8080, source = "blue" }]
    # Loopback for the container's own health check (the edge publishes no port).
    hosts     = join(" ", [local.public_host, "127.0.0.1", "localhost"])
    forwarder = "${local.address.tls}/32"
    keycloak  = "keycloak"
    noindex   = true
    # What a browser sees when an upstream does not answer.
    unavailable_page = file("${path.module}/../../../config/caddy/unavailable.html")
  })

  depends_on = [module.backend, module.web, module.keycloak]
}

resource "docker_image" "caddy" {
  name         = local.images.caddy
  keep_locally = true
}

# The TLS front: Caddy's internal CA on loopback, standing in for Tailscale
# Serve. It replaces X-Forwarded-For with the peer address and forwards
# everything to the edge.
resource "docker_container" "tls" {
  name          = "${var.name_prefix}-tls"
  image         = docker_image.caddy.image_id
  start         = true
  must_run      = false
  restart       = "unless-stopped"
  memory        = var.tls_memory
  memory_swap   = var.tls_memory
  cpus          = var.tls_cpus
  user          = "1000:1000"
  security_opts = [var.container_runtime == "podman" ? "no-new-privileges" : "no-new-privileges:true"]
  capabilities { drop = var.capabilities_to_drop }
  # Not read-only: the provider uploads the Caddyfile into the container. The
  # internal CA lives in /data inside it and is recreated with the container.
  network_mode = "bridge"

  networks_advanced {
    name         = module.network.name
    ipv4_address = local.address.tls
  }

  ports {
    internal = 8443
    external = var.https_port
    ip       = "127.0.0.1"
  }

  upload {
    file    = "/etc/caddy/Caddyfile"
    content = <<-EOT
      {
      	admin off
      	persist_config off
      	skip_install_trust
      ${"\tlocal_certs"}${var.container_runtime == "podman" ? "\n\tauto_https disable_redirects" : ""}
      }

      https://${local.public_host}:8443 {
      	tls internal
      	reverse_proxy ${module.caddy.container_name}:8080 {
      		header_up X-Forwarded-For {remote_host}
      	}
      }
    EOT
  }

  log_driver = var.container_runtime == "podman" ? "journald" : "local"
  log_opts   = var.container_runtime == "podman" ? null : { max-size = "1m", max-file = "2" }

  dynamic "healthcheck" {
    for_each = var.container_runtime == "podman" ? [1] : []
    content {
      test     = ["CMD", "nc", "-z", "127.0.0.1", "8443"]
      interval = "3s"
      timeout  = "2s"
      retries  = 5
    }
  }

  dynamic "labels" {
    for_each = merge(local.container_labels, { "io.vietstar-one.role" = "tls-front" })
    content {
      label = labels.key
      value = labels.value
    }
  }
}
