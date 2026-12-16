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
