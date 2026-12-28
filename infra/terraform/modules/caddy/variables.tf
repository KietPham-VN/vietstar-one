variable "name_prefix" {
  type = string
}

variable "network_name" {
  type = string
}

variable "labels" {
  type = map(string)
}

variable "host_ip" {
  type = string
}

variable "host_port" {
  description = "Loopback port published for the edge; null publishes none (the candidate reaches it through its TLS front only)."
  type        = number
  default     = null
}

variable "native_routes" {
  type    = bool
  default = false
}

variable "caddyfile" {
  description = "Complete Caddyfile; null renders the local development template."
  type        = string
  default     = null
}

variable "ipv4_address" {
  description = "Fixed address on the network, for proxies that must trust this one."
  type        = string
  default     = null
}

variable "network_gateway" {
  description = "Gateway of the network, where Docker's port forwarder delivers connections to a published port; see the output published_port_peer."
  type        = string
  default     = null
}

variable "aliases" {
  description = "Further names on the network, e.g. server for the back-channel listener."
  type        = list(string)
  default     = []
}

variable "preview_port" {
  description = "Loopback port of the preview listener (:8081), which serves the slot a blue-green deploy validates; null publishes none."
  type        = number
  default     = null
}

variable "live_directory" {
  description = "Host directory mounted read-only at /etc/caddy/live, holding the routing files the Caddyfile reads (live and preview); null when it names its slot itself."
  type        = string
  default     = null
}

# The module's defaults are the small budget local development runs with. An
# environment that serves real traffic sets its own (environments/demo).
variable "memory" {
  description = "Memory limit in MiB; swap is allowed up to the same amount again."
  type        = number
  default     = 64

  validation {
    condition     = var.memory >= 32 && floor(var.memory) == var.memory
    error_message = "memory must be a whole number of MiB, at least 32."
  }
}

variable "cpus" {
  description = "CPU limit as Docker's --cpus value, e.g. \"0.25\" or \"1.0\"."
  type        = string
  default     = "0.25"

  validation {
    condition     = can(tonumber(var.cpus)) && try(tonumber(var.cpus) > 0, false)
    error_message = "cpus must be a positive number, written as a string."
  }
}

variable "container_runtime" {
  type    = string
  default = "docker"
}
