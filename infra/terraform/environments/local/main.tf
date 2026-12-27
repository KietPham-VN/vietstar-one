locals {
  host_ip = "127.0.0.1"

  labels = {
    "io.vietstar-one.project"     = "vietstar-one"
    "io.vietstar-one.environment" = "local"
    "io.vietstar-one.instance"    = var.name_prefix
  }

  # Volumes and networks keep `labels` exactly: a label change replaces them. Containers add the owner and the
  # Docker Desktop group (docs/infrastructure/docker-desktop-groups.md); each module adds its service as
  # io.vietstar-one.role. com.docker.compose.project is the only Compose label: never add Compose's own labels.
  # Docker Desktop group: vietstar-one-dev, or vietstar-one-dev-<suffix> for another DEV prefix.
  group = var.name_prefix == "vietstar-one-local" ? "vietstar-one-dev" : replace(var.name_prefix, "vietstar-one-", "vietstar-one-dev-")
  container_labels = merge(local.labels, {
    "io.vietstar-one.managed-by" = "terraform"
    "com.docker.compose.project" = local.group
  })

  ports = {
    postgres     = var.publish_postgres ? var.postgres_port : null
    garage       = var.garage_port
    mailpit_smtp = var.mailpit_smtp_port
    mailpit_web  = var.mailpit_web_port
    caddy        = var.caddy_port
  }
}

module "network" {
  container_runtime = var.container_runtime
  source            = "../../modules/network"
  name_prefix       = var.name_prefix
  labels            = local.labels
}

module "postgres" {
  container_runtime = var.container_runtime
  source            = "../../modules/postgres"
  name_prefix       = var.name_prefix
  network_name      = module.network.name
  labels            = local.labels
  container_labels  = local.container_labels
  host_ip           = local.host_ip
  host_port         = local.ports.postgres
  database          = var.postgres_database
  user              = var.postgres_user
  secret_directory  = var.secret_directories.postgres
}

module "garage" {
  container_runtime = var.container_runtime
  source            = "../../modules/garage"
  name_prefix       = var.name_prefix
  network_name      = module.network.name
  labels            = local.labels
  container_labels  = local.container_labels
  host_ip           = local.host_ip
  host_port         = local.ports.garage
  secret_directory  = var.secret_directories.garage
}

module "mailpit" {
  container_runtime = var.container_runtime
  source            = "../../modules/mailpit"
  name_prefix       = var.name_prefix
  network_name      = module.network.name
  labels            = local.container_labels
  host_ip           = local.host_ip
  smtp_port         = local.ports.mailpit_smtp
  web_port          = local.ports.mailpit_web
}

module "caddy" {
  container_runtime = var.container_runtime
  source            = "../../modules/caddy"
  name_prefix       = var.name_prefix
  network_name      = module.network.name
  labels            = local.container_labels
  host_ip           = local.host_ip
  host_port         = local.ports.caddy
  native_routes     = var.caddy_native_routes
}
