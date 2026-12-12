output "containers" {
  description = "Terraform-managed container names by service."
  value = {
    postgres = module.postgres.container_name
    garage   = module.garage.container_name
    mailpit  = module.mailpit.container_name
    caddy    = module.caddy.container_name
  }
}

output "volumes" {
  description = "Terraform-managed persistent volume names."
  value       = concat([module.postgres.volume_name], module.garage.volume_names)
}

output "network" {
  description = "Dedicated Docker bridge network."
  value       = module.network.name
}

output "labels" {
  description = "Ownership labels on the containers, network and volumes."
  value       = local.labels
}

output "host_ip" {
  description = "IPv4 loopback address used for all published ports."
  value       = local.host_ip
}

output "ports" {
  description = "Published host ports, with PostgreSQL null when unpublished."
  value       = local.ports
}

output "endpoints" {
  description = "Loopback endpoints for developers and operational verification."
  value = tomap({
    postgres     = var.publish_postgres ? "postgresql://${local.host_ip}:${var.postgres_port}/${var.postgres_database}" : null
    garage       = "http://${local.host_ip}:${var.garage_port}"
    mailpit_smtp = "smtp://${local.host_ip}:${var.mailpit_smtp_port}"
    mailpit_web  = "http://${local.host_ip}:${var.mailpit_web_port}"
    caddy        = module.caddy.url
    caddy_health = module.caddy.health_url
  })
}

output "postgres" {
  description = "PostgreSQL connection settings without the password."
  value = {
    host     = local.host_ip
    port     = local.ports.postgres
    database = var.postgres_database
    user     = var.postgres_user
  }
}

output "garage" {
  description = "Local S3 client settings without credentials."
  value = {
    endpoint = "http://${local.host_ip}:${var.garage_port}"
    bucket   = module.garage.bucket
    region   = module.garage.region
  }
}

output "credentials" {
  description = "Local development credentials. Terraform stores these values in state."
  sensitive   = true
  value = {
    postgres_password  = var.postgres_password
    database_url       = var.publish_postgres ? "postgresql://${var.postgres_user}:${replace(urlencode(var.postgres_password), "+", "%20")}@${local.host_ip}:${var.postgres_port}/${var.postgres_database}" : null
    garage_access_key  = var.garage_access_key
    garage_secret_key  = var.garage_secret_key
    garage_admin_token = var.garage_admin_token
  }
}
