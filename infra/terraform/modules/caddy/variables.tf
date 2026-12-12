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
  type = number
}

variable "native_routes" {
  type    = bool
  default = false
}
