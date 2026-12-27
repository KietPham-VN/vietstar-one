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

variable "database" {
  type = string
}

variable "user" {
  type = string
}

variable "secret_directory" {
  description = "Owner-only host directory holding postgres_password; mounted read-only at /run/secrets and read through POSTGRES_PASSWORD_FILE. The password initializes a new data directory only: an existing role keeps its password."
  type        = string
}

variable "memory" {
  description = "Memory limit in MiB (swap is twice this)."
  type        = number
  default     = 384
}

variable "max_connections" {
  description = "PostgreSQL max_connections."
  type        = number
  default     = 30
}

variable "keycloak_database" {
  description = "Create Keycloak's own role and database (keycloak) when the data directory is initialized; needs keycloak_db_password in secret_directory. Existing data directories are never changed."
  type        = bool
  default     = false
}

variable "image" {
  description = "PostgreSQL image; null uses the pin in infra/config/images.json. The DEMO wrapper sets it only to return to the previous major version after an upgrade (docs/deployment/postgres-upgrade.md)."
  type        = string
  default     = null
  nullable    = true
}

variable "container_runtime" {
  type    = string
  default = "docker"
}
