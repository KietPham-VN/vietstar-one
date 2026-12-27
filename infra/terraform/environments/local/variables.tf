variable "name_prefix" {
  description = "Unique Docker resource prefix for this local Terraform state."
  type        = string
  default     = "vietstar-one-local"

  validation {
    condition     = can(regex("^vietstar-one-[a-z0-9][a-z0-9-]{0,31}$", var.name_prefix))
    error_message = "Use vietstar-one- followed by 1–32 lowercase letters, digits or hyphens, beginning with a letter or digit."
  }
}

variable "docker_context" {
  description = "Docker CLI context. Operational tasks select the active context when both Docker connection inputs are unset."
  type        = string
  default     = null
}

variable "docker_host" {
  description = "Optional explicit Docker Engine socket. Use a Docker context for other connection types."
  type        = string
  default     = null

  validation {
    condition     = var.docker_host == null || (contains([null, ""], var.docker_context) && can(regex("^(npipe|unix)://", var.docker_host)))
    error_message = "Use a named pipe or Unix socket for docker_host and leave docker_context unset."
  }
}

variable "publish_postgres" {
  description = "Publish PostgreSQL on loopback for native applications."
  type        = bool
  default     = true
}

variable "postgres_port" {
  description = "Host PostgreSQL port when publish_postgres is enabled."
  type        = number
  default     = 15432
}

variable "garage_port" {
  description = "Host Garage S3 port."
  type        = number
  default     = 13900
}

variable "mailpit_smtp_port" {
  description = "Host Mailpit SMTP port."
  type        = number
  default     = 11025
}

variable "mailpit_web_port" {
  description = "Host Mailpit web port."
  type        = number
  default     = 18025
}

variable "caddy_port" {
  description = "Host Caddy HTTP port."
  type        = number
  default     = 8080

  validation {
    condition = alltrue([
      for port in concat([var.garage_port, var.mailpit_smtp_port, var.mailpit_web_port, var.caddy_port], var.publish_postgres ? [var.postgres_port] : []) :
      port >= 1024 && port <= 65535 && floor(port) == port
    ])
    error_message = "Published host ports must be integers in the range 1024–65535."
  }

  validation {
    condition = (
      length(distinct(concat([var.garage_port, var.mailpit_smtp_port, var.mailpit_web_port, var.caddy_port], var.publish_postgres ? [var.postgres_port] : []))) ==
      (var.publish_postgres ? 5 : 4)
    )
    error_message = "Each published service needs a distinct host port."
  }
}

variable "caddy_native_routes" {
  description = "Enable optional proxy routes to native application processes."
  type        = bool
  default     = false
}

variable "postgres_database" {
  description = "Database created on initial startup."
  type        = string
  default     = "vietstar_one"

  validation {
    condition     = can(regex("^[a-z_][a-z0-9_]{0,62}$", var.postgres_database))
    error_message = "Use a lowercase PostgreSQL identifier of up to 63 characters."
  }
}

variable "postgres_user" {
  description = "Local database owner created on initial startup."
  type        = string
  default     = "vietstar"

  validation {
    condition     = can(regex("^[a-z_][a-z0-9_]{0,62}$", var.postgres_user))
    error_message = "Use a lowercase PostgreSQL identifier of up to 63 characters."
  }
}

variable "secret_directories" {
  description = "Owner-only host directories with the PostgreSQL and Garage credential files, mounted read-only at /run/secrets. local.ps1 writes them from secrets.json and the generated secret-directories.auto.tfvars.json; Terraform never receives a credential."
  type = object({
    postgres = string
    garage   = string
  })
  nullable = false
}

variable "container_runtime" {
  type    = string
  default = "docker"

  validation {
    condition     = contains(["docker", "podman"], var.container_runtime)
    error_message = "Use docker or podman."
  }
}
