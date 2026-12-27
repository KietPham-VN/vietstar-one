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
  description = "Keycloak image built by docker/keycloak.Dockerfile: a digest, an immutable commit tag or a local build tag. Never `latest`."
  type        = string

  validation {
    condition     = !can(regex(":latest$", var.image)) && can(regex("(@sha256:[0-9a-f]{64}$|:sha-[0-9a-f]{7,40}$|:local-[a-z0-9.-]+$)", var.image))
    error_message = "Use an immutable reference: repo@sha256:<digest>, repo:sha-<commit> or a local build tag repo:local-<name>."
  }
}

variable "public_url" {
  description = "Public https origin; Keycloak's hostname is <public_url>/auth."
  type        = string

  validation {
    condition     = can(regex("^https://[a-z0-9.-]+(:[0-9]+)?$", var.public_url))
    error_message = "public_url must be a lowercase https origin without a path."
  }
}

variable "trusted_proxies" {
  description = "Addresses whose X-Forwarded-* headers Keycloak honours (the edge proxy)."
  type        = list(string)
}

variable "database_host" {
  type    = string
  default = "postgres"
}

variable "database" {
  description = "Keycloak's own database on the shared PostgreSQL instance (never the application database)."
  type        = string
  default     = "keycloak"
}

variable "database_user" {
  type    = string
  default = "keycloak"
}

variable "database_pool_size" {
  type    = number
  default = 8
}

variable "secret_directory" {
  description = <<-EOT
    Owner-only host directory mounted read-only at /run/secrets holding
    keycloak.conf (db-password and, until the realm is provisioned,
    bootstrap-admin-username and bootstrap-admin-password). UID 1000 must be
    able to read it.
  EOT
  type        = string
}

variable "memory" {
  description = "MiB. Measured: 640 MiB in use under a 768 MiB limit with one realm."
  type        = number
  default     = 768
}

variable "cpus" {
  type    = string
  default = "1.5"
}

variable "realm_directory" {
  description = "Owner-only host directory with the rendered realm file (client secrets inside), imported when the realm does not exist. Null: no import."
  type        = string
  default     = null
}


variable "container_runtime" {
  type    = string
  default = "docker"
}

variable "capabilities_to_drop" {
  type    = list(string)
  default = ["ALL"]
}
