variable "name_prefix" {
  type = string
}

variable "labels" {
  type = map(string)
}

resource "docker_network" "local" {
  name   = "${var.name_prefix}-network"
  driver = "bridge"

  dynamic "labels" {
    for_each = var.labels
    content {
      label = labels.key
      value = labels.value
    }
  }
}

output "name" {
  value = docker_network.local.name
}
