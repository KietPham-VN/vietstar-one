output "public_url" {
  value = local.public_url
}

output "network" {
  value = module.network.name
}

output "containers" {
  value = {
    postgres = "${var.name_prefix}-postgres"
    pod      = docker_container.pod.name
    garage   = "${var.name_prefix}-garage"
    mailpit  = "${var.name_prefix}-mailpit"
    keycloak = "${var.name_prefix}-keycloak"
    server   = module.backend.server_container_names["blue"]
    worker   = module.backend.worker_container_name
    web      = module.web.container_names["blue"]
    caddy    = "${var.name_prefix}-caddy"
    tls      = docker_container.tls.name
  }
}
