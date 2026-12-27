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

variable "container_runtime" {
  description = "docker or podman: selects the provider attributes that the engine reads back."
  type        = string
  default     = "docker"
}

variable "capabilities_to_drop" {
  description = "ALL on Docker; the engine's default capability set on Podman, which reports ALL expanded."
  type        = list(string)
  default     = ["ALL"]
}
