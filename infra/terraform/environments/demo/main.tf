locals {
  labels = {
    "io.vietstar-one.project"     = "vietstar-one"
    "io.vietstar-one.environment" = "demo"
    "io.vietstar-one.instance"    = var.name_prefix
    "io.vietstar-one.purpose"     = var.instance_purpose
  }

  # Fixed addresses: the server trusts X-Forwarded-For only from these.
  address = {
    gateway = cidrhost(var.subnet, 1)
    caddy   = cidrhost(var.subnet, 10)
    server  = cidrhost(var.subnet, 20)
    worker  = cidrhost(var.subnet, 21)
  }

  public_host = regex("^https://([^/:]+)", var.public_url)[0]
}

module "network" {
  source      = "../../modules/network"
  name_prefix = var.name_prefix
  labels      = local.labels
  subnet      = var.subnet
}

module "postgres" {
  source       = "../../modules/postgres"
  name_prefix  = var.name_prefix
  network_name = module.network.name
  labels       = local.labels
  host_ip      = "127.0.0.1"
  host_port    = null # reachable only on the demo network
  database     = var.postgres_database
  user         = var.postgres_user
  # demo.ps1 writes the credential files of every container before each plan.
  secret_directory = var.secret_directories.postgres
  memory           = var.postgres_memory
  image            = var.postgres_image
}

module "garage" {
  source           = "../../modules/garage"
  name_prefix      = var.name_prefix
  network_name     = module.network.name
  labels           = local.labels
  host_ip          = "127.0.0.1"
  host_port        = null # S3 only on the demo network; operators use docker exec
  secret_directory = var.secret_directories.garage
  memory           = var.garage_memory
  # In the pod: the server reaches S3 on 127.0.0.1:3900.
  network_container = docker_container.pod.id
}

# The pod: a pause container that only holds a network namespace and the
# application's fixed address. The server, Garage and (on verification
# instances) the test mailbox join it, so S3 and test SMTP stay on loopback
# without relaxing the server's loopback-only rule for plain HTTP and SMTP.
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
  network_mode  = "bridge"
  read_only     = true
  user          = "65535:65535"
  security_opts = ["no-new-privileges:true"]
  capabilities { drop = ["ALL"] }

  networks_advanced {
    name         = module.network.name
    ipv4_address = local.address.server
  }

  # Verification instances: the test mailbox's web UI, loopback only.
  dynamic "ports" {
    for_each = var.test_mailbox_port == null ? [] : [var.test_mailbox_port]
    content {
      internal = 8025
      external = ports.value
      ip       = "127.0.0.1"
    }
  }

  log_driver = "local"
  log_opts   = { max-size = "1m", max-file = "2" }

  dynamic "labels" {
    for_each = merge(local.labels, { "io.vietstar-one.role" = "pod" })
    content {
      label = labels.key
      value = labels.value
    }
  }
}

module "application" {
  source       = "../../modules/application"
  name_prefix  = var.name_prefix
  network_name = module.network.name
  labels       = local.labels
  image        = var.image
  public_url   = var.public_url
  # Only the edge Caddy: it resolves the client behind the Docker port
  # forwarder and sends that single address (Caddyfile.demo.tftpl).
  trusted_proxies = ["${local.address.caddy}/32"]
  pod_container   = docker_container.pod.id
  worker_ipv4     = local.address.worker
  s3_endpoint     = "http://127.0.0.1:3900"
  s3_bucket       = module.garage.bucket
  s3_region       = module.garage.region
  # demo.ps1 writes the credential files from the instance's secrets before
  # every plan; the database URL names the postgres container, which
  # Docker's DNS on the instance network resolves.
  secret_directories = { server = var.secret_directories.server, worker = var.secret_directories.worker }
  mail_from          = var.smtp == null ? null : var.smtp.from
  test_mailbox       = var.test_mailbox_port != null
  media_sweep        = var.media_sweep
  server_memory      = var.server_memory
  worker_memory      = var.worker_memory

  depends_on = [module.postgres, module.garage]
}

module "caddy" {
  source       = "../../modules/caddy"
  name_prefix  = var.name_prefix
  network_name = module.network.name
  labels       = local.labels
  host_ip      = "127.0.0.1"
  host_port    = var.http_port
  ipv4_address = local.address.caddy
  caddyfile = templatefile("${path.module}/../../../config/caddy/Caddyfile.demo.tftpl", {
    hosts     = join(" ", [local.public_host, "127.0.0.1", "localhost"])
    forwarder = "${local.address.gateway}/32"
    server    = docker_container.pod.name
    noindex   = var.noindex
  })

  depends_on = [module.application]
}

module "cloudflared" {
  count        = var.cloudflare_tunnel_token == null ? 0 : 1
  source       = "../../modules/cloudflared"
  name_prefix  = var.name_prefix
  network_name = module.network.name
  labels       = local.labels
  image        = var.cloudflared_image
  tunnel_token = var.cloudflare_tunnel_token
}
