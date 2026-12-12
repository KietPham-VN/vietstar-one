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

variable "memory" {
  description = "Memory limit in MiB (swap is twice this)."
  type        = number
  default     = 192
}

variable "rpc_secret" {
  type      = string
  sensitive = true
}

variable "admin_token" {
  type      = string
  sensitive = true
}

variable "network_container" {
  description = "ID of a container whose network namespace Garage joins; null attaches Garage to network_name."
  type        = string
  default     = null
}
