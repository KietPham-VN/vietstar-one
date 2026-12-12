variable "name_prefix" {
  type = string
}

variable "network_name" {
  type = string
}

variable "labels" {
  type = map(string)
}

variable "image" {
  description = "Pinned cloudflared image (tag and digest)."
  type        = string
}

variable "tunnel_token" {
  description = "Connector token of a remotely managed tunnel."
  type        = string
  sensitive   = true
}
