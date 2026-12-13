variable "name_prefix" {
  type = string
}

variable "network_name" {
  type = string
}

variable "labels" {
  type = map(string)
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
