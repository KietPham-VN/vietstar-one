output "containers" {
  description = "Container names by service."
  value = {
    postgres = module.postgres.container_name
    pod      = docker_container.pod.name
    garage   = module.garage.container_name
    keycloak = module.keycloak.container_name
    server   = module.backend.server_container_name
    worker   = module.backend.worker_container_name
    web      = module.web.container_name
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

output "images" {
  value = var.images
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

output "release" {
  value = var.release
}
