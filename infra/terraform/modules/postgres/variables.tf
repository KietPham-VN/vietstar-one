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

variable "password" {
  type      = string
  sensitive = true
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
