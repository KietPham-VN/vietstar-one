locals {
  labels = {
    "io.vietstar-one.project"     = "vietstar-one"
    "io.vietstar-one.environment" = "demo"
    "io.vietstar-one.instance"    = var.name_prefix
    "io.vietstar-one.purpose"     = var.instance_purpose
  }

  # Volumes and networks keep `labels` exactly: a label change replaces them. Containers add the owner and the
  # Docker Desktop group (vietstar-docs:docker-desktop-groups); each module adds its service as
  # io.vietstar-one.role. com.docker.compose.project is the only Compose label: never add Compose's own labels.
  # Docker Desktop group: the real DEMO, or one group per verification instance.
  group = var.instance_purpose == "demo" ? "vietstar-one-demo" : (var.name_prefix == "vietstar-one-demo-verify" ? "vietstar-one-verify" : replace(var.name_prefix, "vietstar-one-demo-", "vietstar-one-verify-"))
  container_labels = merge(local.labels, {
    "io.vietstar-one.managed-by" = "terraform"
    "com.docker.compose.project" = local.group
  })

  # Fixed addresses: the server and Keycloak trust X-Forwarded-For only from Caddy.
  address = {
    gateway = cidrhost(var.subnet, 1)
    caddy   = cidrhost(var.subnet, 10)
    server  = cidrhost(var.subnet, 20)
  }

  # Containers without a fixed address get theirs from the upper half, where no fixed address is (var.dynamic_range).
  dynamic_range = var.dynamic_range ? cidrsubnet(var.subnet, 1, 1) : null

  public_host = regex("^https://([^/:]+)", var.public_url)[0]

  # Blue-green (vietstar-docs:blue-green): each slot's server listens on its
  # own ports in the shared pod; its renderer reads from it. Without slots (an
  # instance from before blue-green, or a plan preview), the release runs in blue.
  slot_ports = {
    blue  = { http = 8001, grpc = 50051 }
    green = { http = 8002, grpc = 50052 }
  }
  slots = var.slots == null ? { blue = { backend = var.images.backend, web = var.images.web } } : var.slots
}

module "network" {
  container_runtime = var.container_runtime
  source            = "../../modules/network"
  name_prefix       = var.name_prefix
  labels            = local.labels
  subnet            = var.subnet
  dynamic_range     = local.dynamic_range
  fixed_addresses   = values(local.address)
}

module "postgres" {
  container_runtime = var.container_runtime
  source            = "../../modules/postgres"
  name_prefix       = var.name_prefix
  network_name      = module.network.name
  labels            = local.labels
  container_labels  = local.container_labels
  host_ip           = "127.0.0.1"
  host_port         = null # reachable only on the demo network
  database          = var.postgres_database
  user              = var.postgres_user
  # demo.ps1 writes the credential files of every container before each plan.
  secret_directory = var.secret_directories.postgres
  memory           = var.postgres_memory
  image            = var.postgres_image
  # Keycloak's own role and database, created with a new data directory.
  keycloak_database = true
  # The application pool, Keycloak's pool, the worker and operator margin.
  max_connections = 50
}

module "garage" {
  container_runtime = var.container_runtime
  source            = "../../modules/garage"
  name_prefix       = var.name_prefix
  network_name      = module.network.name
  labels            = local.labels
  container_labels  = local.container_labels
  host_ip           = "127.0.0.1"
  host_port         = null # S3 only on the demo network; operators use docker exec
  secret_directory  = var.secret_directories.garage
  memory            = var.garage_memory
  # In the pod: the server reaches S3 on 127.0.0.1:3900.
  network_container = docker_container.pod.id
}

# The pod: a pause container that only holds a network namespace and the
# application's fixed address (alias "app"). The slots' servers and Garage join
# it, so S3 stays on each server's loopback; the servers differ by port. The
# alias "server" belongs to the edge (Keycloak's back-channel logout).
# Docker starts it before the containers that join it, also after a restart.
resource "docker_image" "pause" {
  name         = jsondecode(file("${path.module}/../../../config/images.json")).pause
  keep_locally = true
}

resource "docker_container" "pod" {
  name        = "${var.name_prefix}-app"
  image       = docker_image.pause.image_id
  start       = true
  must_run    = true
  restart     = "unless-stopped"
  memory      = 16
  memory_swap = 16
  # A fixed address needs network_mode "bridge": the provider then detaches
  # the default bridge before the first start and attaches the network with
  # its IPAM settings (with the network itself as network_mode they are
  # silently ignored).
  network_mode = "bridge"
  read_only    = true
  user         = "65535:65535"
  # Podman reports the bare option and expands ALL into its default set (ADR 0017).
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

# The test mailbox of verification instances: Keycloak sends its email there
# (the realm's SMTP server, demo.ps1); its web UI and SMTP are loopback only.
module "mailpit" {
  count             = var.test_mailbox_port == null ? 0 : 1
  container_runtime = var.container_runtime
  source            = "../../modules/mailpit"
  name_prefix       = var.name_prefix
  network_name      = module.network.name
  labels            = local.container_labels
  host_ip           = "127.0.0.1"
  smtp_port         = var.test_mailbox_port + 1
  web_port          = var.test_mailbox_port
}

module "keycloak" {
  container_runtime    = var.container_runtime
  capabilities_to_drop = var.capabilities_to_drop
  source               = "../../modules/keycloak"
  name_prefix          = var.name_prefix
  network_name         = module.network.name
  labels               = local.container_labels
  image                = var.images.keycloak
  public_url           = var.public_url
  # Only the edge Caddy, as for the server.
  trusted_proxies  = ["${local.address.caddy}/32"]
  database_host    = module.postgres.container_name
  secret_directory = var.secret_directories.keycloak
  realm_directory  = var.secret_directories.realm
  memory           = var.keycloak_memory

  depends_on = [module.postgres]
}

module "backend" {
  container_runtime    = var.container_runtime
  capabilities_to_drop = var.capabilities_to_drop
  source               = "../../modules/backend"
  name_prefix          = var.name_prefix
  network_name         = module.network.name
  labels               = local.container_labels
  slots = { for slot, images in local.slots : slot => {
    image     = images.backend
    http_port = local.slot_ports[slot].http
    grpc_port = local.slot_ports[slot].grpc
  } }
  # One worker, from the active release.
  worker_image  = var.images.backend
  pod_container = docker_container.pod.id
  public_url    = var.public_url
  # Only the edge Caddy: it resolves the client behind the engine's port
  # forwarder and sends that single address (Caddyfile.candidate.tftpl).
  trusted_proxies       = ["${local.address.caddy}/32"]
  keycloak_internal_url = "http://keycloak:8080"
  s3_bucket             = module.garage.bucket
  s3_region             = module.garage.region
  # demo.ps1 writes the credential files from the instance's secrets before
  # every plan; Terraform receives only their directories.
  secret_directories = { server = var.secret_directories.server, worker = var.secret_directories.worker }
  media_sweep        = var.media_sweep
  server_memory      = var.server_memory
  worker_memory      = var.worker_memory
  otlp_endpoint      = var.otlp_endpoint

  browser_telemetry_sample = var.browser_telemetry_sample

  depends_on = [module.postgres, module.garage, module.keycloak]
}

module "web" {
  container_runtime    = var.container_runtime
  capabilities_to_drop = var.capabilities_to_drop
  source               = "../../modules/web"
  name_prefix          = var.name_prefix
  network_name         = module.network.name
  labels               = local.container_labels
  slots = { for slot, images in local.slots : slot => {
    image            = images.web
    api_internal_url = "http://app:${local.slot_ports[slot].http}"
  } }
  public_url = var.public_url
  memory     = var.web_memory

  browser_telemetry_sample = var.browser_telemetry_sample
  analytics_measurement_id = var.analytics_measurement_id
}

# One origin, three upstreams: gRPC-Web, /api, /media, robots and sitemaps
# to the live slot's server; the public Keycloak endpoints; everything else to
# the live slot's renderer. The template is the candidate's, tested by
# infra/scripts/tests/candidate-routing.tests.ps1 and blue-green.tests.ps1.
# Which slot is live is not Terraform's: Caddy reads the files live and preview
# in live_directory on every request, and demo.ps1 replaces them atomically to
# switch. Caddy is neither restarted nor reloaded for a switch.
module "caddy" {
  container_runtime = var.container_runtime
  source            = "../../modules/caddy"
  name_prefix       = var.name_prefix
  network_name      = module.network.name
  labels            = local.container_labels
  host_ip           = "127.0.0.1"
  host_port         = var.http_port
  preview_port      = var.preview_port
  live_directory    = var.live_directory
  memory            = var.caddy_memory
  cpus              = var.caddy_cpus
  ipv4_address      = local.address.caddy
  network_gateway   = local.address.gateway
  aliases           = ["server"]
  caddyfile = templatefile("${path.module}/../../../config/caddy/Caddyfile.candidate.tftpl", {
    slots = [for name, ports in local.slot_ports : { name = name, server = "app:${ports.http}", web = "web-${name}:4000" }]
    live  = "{file./etc/caddy/live/live}"
    sites = concat(
      [{ port = 8080, source = "{file./etc/caddy/live/live}" }],
      var.preview_port == null ? [] : [{ port = 8081, source = "{file./etc/caddy/live/preview}" }],
    )
    hosts = join(" ", [local.public_host, "127.0.0.1", "localhost"])
    # Tailscale Serve reaches Caddy through the loopback port. Only the peer
    # the engine delivers those connections from may name the client: the
    # gateway on Docker, Caddy's own address on rootless Podman
    # (published_port_peer), or what the operator states instead.
    forwarder = join(" ", coalesce(var.edge_forwarders, ["${module.caddy.published_port_peer}/32"]))
    keycloak  = "keycloak"
    noindex   = var.noindex
    # What a browser sees when an upstream does not answer.
    unavailable_page = file("${path.module}/../../../config/caddy/unavailable.html")
  })

  depends_on = [module.backend, module.web, module.keycloak]
}

module "cloudflared" {
  count            = var.secret_directories.cloudflared == null ? 0 : 1
  source           = "../../modules/cloudflared"
  name_prefix      = var.name_prefix
  network_name     = module.network.name
  labels           = local.container_labels
  image            = var.cloudflared_image
  secret_directory = var.secret_directories.cloudflared

  container_runtime    = var.container_runtime
  capabilities_to_drop = var.capabilities_to_drop
}
