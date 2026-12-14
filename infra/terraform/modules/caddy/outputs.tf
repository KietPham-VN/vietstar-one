output "container_name" {
  value = docker_container.this.name
}

output "url" {
  value = var.host_port == null ? null : "http://${var.host_ip}:${var.host_port}"
}

output "health_url" {
  value = var.host_port == null ? null : "http://${var.host_ip}:${var.host_port}/healthz"
}
