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
  source          = "../../modules/postgres"
  name_prefix     = var.name_prefix
  network_name    = module.network.name
  labels          = local.labels
  host_ip         = "127.0.0.1"
  host_port       = null # reachable only on the demo network
  database        = var.postgres_database
  user            = var.postgres_user
  password        = var.postgres_password
  memory          = var.postgres_memory
  max_connections = 30
}

module "garage" {
  source       = "../../modules/garage"
  name_prefix  = var.name_prefix
  network_name = module.network.name
  labels       = local.labels
  host_ip      = "127.0.0.1"
  host_port    = null # S3 only on the demo network; operators use docker exec
  rpc_secret   = var.garage_rpc_secret
  admin_token  = var.garage_admin_token
  memory       = var.garage_memory
  # In the pod: the server reaches S3 on 127.0.0.1:3900.
  network_container = docker_container.pod.id
}

# The pod: a pause container that only holds a network namespace and the
# application's fixed address. The server, Garage and (on verification
# instances) the test mailbox join it, so S3 and test SMTP stay on loopback
# without relaxing the server's loopback-only rule for plain HTTP and SMTP.
# Docker starts it before the containers that join it, also after a restart.
resource "docker_image" "pause" {
  name         = "registry.k8s.io/pause:3.10.1@sha256:278fb9dbcca9518083ad1e11276933a2e96f23de604a3a08cc3c80002767d24c"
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
  # The edge Caddy, and the Docker port forwarder (gateway) through which
  # Tailscale Serve and loopback clients arrive. Nothing else.
  trusted_proxies = ["${local.address.caddy}/32", "${local.address.gateway}/32"]
  pod_container   = docker_container.pod.id
  worker_ipv4     = local.address.worker
  # Container names: Docker's DNS on the instance network resolves them.
  database_host     = module.postgres.container_name
  database_name     = var.postgres_database
  database_user     = var.postgres_user
  database_password = var.postgres_password
  s3_endpoint       = "http://127.0.0.1:3900"
  s3_bucket         = module.garage.bucket
  s3_region         = module.garage.region
  s3_access_key     = var.garage_access_key
  s3_secret_key     = var.garage_secret_key
  smtp              = var.smtp
  test_mailbox      = var.test_mailbox_port != null
  media_sweep       = var.media_sweep
  server_memory     = var.server_memory
  worker_memory     = var.worker_memory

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
