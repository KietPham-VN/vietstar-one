output "container_name" {
  value = docker_container.this.name
}

output "url" {
  value = "http://${var.host_ip}:${var.host_port}"
}

output "health_url" {
  value = "http://${var.host_ip}:${var.host_port}/healthz"
}
