variable "name_prefix" {
  type = string
}

variable "labels" {
  type = map(string)
}

variable "subnet" {
  description = "IPv4 subnet (CIDR) for fixed container addresses; null lets Docker choose."
  type        = string
  default     = null
}

resource "docker_network" "local" {
  name   = "${var.name_prefix}-network"
  driver = "bridge"

  ipam_options = var.container_runtime == "podman" ? { driver = "host-local" } : null

  dynamic "ipam_config" {
    for_each = var.subnet == null ? [] : [var.subnet]
    content {
      subnet  = ipam_config.value
      gateway = cidrhost(ipam_config.value, 1)
    }
  }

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

variable "container_runtime" {
  type    = string
  default = "docker"
}
