variable "name_prefix" {
  type = string
}

variable "network_name" {
  type = string
}

variable "labels" {
  description = "Labels of every resource, volumes included (a change replaces the volumes)."
  type        = map(string)
}

variable "container_labels" {
  description = "Labels of the container only (owner, Docker Desktop group): never on the volumes."
  type        = map(string)
  default     = {}
}

variable "host_ip" {
  type = string
}

variable "host_port" {
  type     = number
  nullable = true
}

variable "memory" {
  description = "Memory limit in MiB (swap is twice this)."
  type        = number
  default     = 192
}

variable "secret_directory" {
  description = "Owner-only host directory holding rpc_secret and admin_token; mounted read-only at /run/secrets and read through GARAGE_RPC_SECRET_FILE and GARAGE_ADMIN_TOKEN_FILE."
  type        = string
}

variable "network_container" {
  description = "ID of a container whose network namespace Garage joins; null attaches Garage to network_name."
  type        = string
  default     = null
}

variable "container_runtime" {
  type    = string
  default = "docker"
}
