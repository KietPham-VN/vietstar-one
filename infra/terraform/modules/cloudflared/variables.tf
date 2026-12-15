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

variable "secret_directory" {
  description = "Owner-only host directory mounted read-only at /run/secrets, holding tunnel_token (the connector token of a remotely managed tunnel). UID 65532 must be able to read it."
  type        = string
}
