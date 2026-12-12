output "server_container" {
  value = docker_container.server.name
}

output "worker_container" {
  value = docker_container.worker.name
}

output "image" {
  description = "The configured image reference and the image ID it resolved to."
  value = {
    reference = var.image
    id        = docker_image.release.image_id
  }
}
