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

variable "dynamic_range" {
  description = "Part of the subnet (CIDR) the engine gives addresses from to containers without a fixed one; null leaves it the whole subnet. An engine sets it only when it creates a network: changing it replaces the network."
  type        = string
  default     = null
}

variable "fixed_addresses" {
  description = "Addresses that containers ask for by name; each must be in the subnet and outside dynamic_range."
  type        = list(string)
  default     = []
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
      # An engine holds an address only while its container runs. Without a range it can give the fixed address of a
      # container at rest to another one, and the owner then cannot start.
      ip_range = var.dynamic_range
    }
  }

  lifecycle {
    precondition {
      condition = var.dynamic_range == null || try(alltrue([
        for address in concat([split("/", var.dynamic_range)[0]], var.fixed_addresses) :
        cidrhost("${address}/${split("/", var.subnet)[1]}", 0) == cidrhost(var.subnet, 0)
      ]) && tonumber(split("/", var.dynamic_range)[1]) >= tonumber(split("/", var.subnet)[1]), false)
      error_message = "dynamic_range and every fixed address must be in the subnet."
    }
    precondition {
      condition = var.dynamic_range == null || try(alltrue([
        for address in var.fixed_addresses :
        cidrhost("${address}/${split("/", var.dynamic_range)[1]}", 0) != cidrhost(var.dynamic_range, 0)
      ]), false)
      error_message = "A fixed address lies in dynamic_range: the engine could give it to another container."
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
