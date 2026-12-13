locals {
  host_ip = "127.0.0.1"

  labels = {
    "io.vietstar-one.project"     = "vietstar-one"
    "io.vietstar-one.environment" = "local"
    "io.vietstar-one.instance"    = var.name_prefix
  }

  ports = {
    postgres     = var.publish_postgres ? var.postgres_port : null
    garage       = var.garage_port
    mailpit_smtp = var.mailpit_smtp_port
    mailpit_web  = var.mailpit_web_port
    caddy        = var.caddy_port
  }
}

module "network" {
  source      = "../../modules/network"
  name_prefix = var.name_prefix
  labels      = local.labels
}

module "postgres" {
  source           = "../../modules/postgres"
  name_prefix      = var.name_prefix
  network_name     = module.network.name
  labels           = local.labels
  host_ip          = local.host_ip
  host_port        = local.ports.postgres
  database         = var.postgres_database
  user             = var.postgres_user
  secret_directory = var.secret_directories.postgres
}

module "garage" {
  source           = "../../modules/garage"
  name_prefix      = var.name_prefix
  network_name     = module.network.name
  labels           = local.labels
  host_ip          = local.host_ip
  host_port        = local.ports.garage
  secret_directory = var.secret_directories.garage
}

module "mailpit" {
  source       = "../../modules/mailpit"
  name_prefix  = var.name_prefix
  network_name = module.network.name
  labels       = local.labels
  host_ip      = local.host_ip
  smtp_port    = local.ports.mailpit_smtp
  web_port     = local.ports.mailpit_web
}

module "caddy" {
  source        = "../../modules/caddy"
  name_prefix   = var.name_prefix
  network_name  = module.network.name
  labels        = local.labels
  host_ip       = local.host_ip
  host_port     = local.ports.caddy
  native_routes = var.caddy_native_routes
}
