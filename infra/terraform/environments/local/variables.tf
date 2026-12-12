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

variable "postgres_password" {
  description = "Local database password. Supply through ignored local inputs."
  type        = string
  sensitive   = true
  nullable    = false

  validation {
    condition     = length(var.postgres_password) >= 16 && !can(regex("[\r\n\u0000]", var.postgres_password))
    error_message = "The PostgreSQL password must contain at least 16 characters and no line breaks or NUL bytes."
  }
}

variable "garage_rpc_secret" {
  description = "Garage RPC secret as 32 random bytes encoded in lowercase hex."
  type        = string
  sensitive   = true
  nullable    = false

  validation {
    condition     = can(regex("^[0-9a-f]{64}$", var.garage_rpc_secret))
    error_message = "The Garage RPC secret must be 64 lowercase hexadecimal characters."
  }
}

variable "garage_admin_token" {
  description = "Garage local admin token as 32 random bytes encoded in lowercase hex."
  type        = string
  sensitive   = true
  nullable    = false

  validation {
    condition     = can(regex("^[0-9a-f]{64}$", var.garage_admin_token))
    error_message = "The Garage admin token must be 64 lowercase hexadecimal characters."
  }
}

variable "garage_access_key" {
  description = "Application-specific S3 access key to import during local initialization."
  type        = string
  sensitive   = true
  nullable    = false

  validation {
    condition     = can(regex("^GK[0-9a-f]{32}$", var.garage_access_key))
    error_message = "The Garage access key must start with GK followed by 32 lowercase hexadecimal characters."
  }
}

variable "garage_secret_key" {
  description = "Garage application S3 secret as 32 random bytes encoded in lowercase hex."
  type        = string
  sensitive   = true
  nullable    = false

  validation {
    condition     = can(regex("^[0-9a-f]{64}$", var.garage_secret_key))
    error_message = "The Garage S3 secret must be 64 lowercase hexadecimal characters."
  }
}
