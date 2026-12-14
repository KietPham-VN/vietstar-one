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
