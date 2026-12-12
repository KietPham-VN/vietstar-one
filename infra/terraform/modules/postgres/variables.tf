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
