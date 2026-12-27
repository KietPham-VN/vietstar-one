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

variable "smtp_port" {
  type = number
}

variable "web_port" {
  type = number
}

variable "container_runtime" {
  type    = string
  default = "docker"
}
