variable "docker_host" {
  type = string
}

variable "name_prefix" {
  description = "Prefix of every object of this monitoring stack."
  type        = string
}

variable "watched" {
  description = "Container prefix of the stack it watches (vietstar-one-demo, vietstar-candidate); its network must exist."
  type        = string
}

variable "public_url" {
  description = "The watched stack's public origin for the TLS probe, or null."
  type        = string
  default     = null
}

variable "grafana_port" {
  description = "Loopback port of Grafana, the only published one."
  type        = number
}

variable "docker_socket_group" {
  description = "Group that owns the Docker socket: 0 on Docker Desktop, the docker group's ID on a Linux host."
  type        = number
  default     = 0
}

variable "directories" {
  description = "Host directories monitoring.ps1 writes: one per service (configuration), <service>_secrets, and metrics."
  type        = map(string)
}

variable "config_hashes" {
  description = "Hash of each service's configuration (never of a credential): a change replaces the container, which reads it at start."
  type        = map(string)
}
