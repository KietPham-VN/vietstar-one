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

variable "container_runtime" {
  description = "The engine behind docker_host, which is the watched stack's (ADR 0017). Podman gets the provider attributes that its compatibility API reads back."
  type        = string
  default     = "docker"

  validation {
    condition     = contains(["docker", "podman"], var.container_runtime)
    error_message = "Use docker or podman."
  }
}

variable "podman_socket_directory" {
  description = "Podman only: the host directory of the user's API socket podman.sock. The directory is mounted, so a socket that systemd creates again is seen."
  type        = string
  default     = null

  validation {
    condition     = (var.container_runtime == "podman") == (var.podman_socket_directory != null)
    error_message = "podman_socket_directory is required on Podman and unused on Docker."
  }
}

variable "capabilities_to_drop" {
  description = "Capabilities the containers drop: ALL on Docker; on Podman its default bounding set, which it reports instead of ALL."
  type        = list(string)
  default     = ["ALL"]
}

variable "memory_measured" {
  description = "Whether the engine measures the containers' memory. When it does not, the collector drops the zeros it would otherwise report."
  type        = bool
  default     = true
}

variable "directories" {
  description = "Host directories monitoring.ps1 writes: one per service (configuration), <service>_secrets, and metrics. A change comes in a new directory, which replaces the container that mounts it."
  type        = map(string)
}
