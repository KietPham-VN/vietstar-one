output "containers" {
  description = "Container names by service."
  value = {
    postgres = module.postgres.container_name
    pod      = docker_container.pod.name
    garage   = module.garage.container_name
    server   = module.application.server_container
    worker   = module.application.worker_container
    caddy    = module.caddy.container_name
  }
}

output "volumes" {
  value = concat([module.postgres.volume_name], module.garage.volume_names)
}

output "network" {
  value = module.network.name
}

output "labels" {
  value = local.labels
}

output "origin" {
  description = "Loopback origin that Tailscale Serve (or a tunnel) proxies to."
  value       = module.caddy.url
}

output "public_url" {
  value = var.public_url
}

output "image" {
  value = module.application.image
}

output "postgres" {
  description = "Connection settings without the password (demo network only)."
  value = {
    host     = module.postgres.container_name
    database = var.postgres_database
    user     = var.postgres_user
  }
}

output "garage" {
  value = {
    bucket = module.garage.bucket
    region = module.garage.region
  }
}

output "credentials" {
  description = "Demo credentials. Terraform state holds them; keep it owner-only."
  sensitive   = true
  value = {
    database_url      = "postgresql://${replace(urlencode(var.postgres_user), "+", "%20")}:${replace(urlencode(var.postgres_password), "+", "%20")}@${module.postgres.container_name}:5432/${var.postgres_database}"
    garage_access_key = var.garage_access_key
    garage_secret_key = var.garage_secret_key
  }
}
