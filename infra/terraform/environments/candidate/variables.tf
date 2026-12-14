variable "docker_context" {
  type    = string
  default = null
}

variable "docker_host" {
  type    = string
  default = null
}

variable "name_prefix" {
  description = "Prefix of every container, volume and network; never one of the DEV or DEMO prefixes."
  type        = string
  default     = "vietstar-candidate"

  validation {
    condition     = can(regex("^vietstar-candidate(-[a-z0-9]+)?$", var.name_prefix))
    error_message = "The candidate prefix must start with vietstar-candidate."
  }
}

variable "subnet" {
  description = "The candidate network; distinct from DEMO (172.31.250.0/24) and its verification instance (172.31.251.0/24)."
  type        = string
  default     = "172.31.252.0/24"
}

variable "public_host" {
  description = "The candidate's public host name. Not loopback: the server refuses loopback origins in production. Only clients resolve it (to 127.0.0.1, e.g. Chromium's --host-resolver-rules or curl --resolve); no host setting changes."
  type        = string
  default     = "candidate.vietstar.test"

  validation {
    condition     = can(regex("^[a-z0-9-]+(\\.[a-z0-9-]+)+$", var.public_host)) && !endswith(var.public_host, ".localhost")
    error_message = "public_host must be a dotted, non-loopback host name."
  }
}

variable "https_port" {
  description = "Loopback port of the TLS front (https://<public_host>:<port>)."
  type        = number
  default     = 18443
}

variable "mailpit_smtp_port" {
  description = "Loopback port of the test mailbox's SMTP listener (Keycloak uses it on the network)."
  type        = number
  default     = 11026
}

variable "mailpit_web_port" {
  description = "Loopback port of the test mailbox's web interface."
  type        = number
  default     = 18026
}

variable "postgres_database" {
  type    = string
  default = "vietstar_candidate"
}

variable "postgres_user" {
  type    = string
  default = "vietstar_candidate"
}

variable "images" {
  description = "Immutable references of the three candidate images (local build tags or digests)."
  type = object({
    backend  = string
    web      = string
    keycloak = string
  })
}

variable "secret_directories" {
  description = "Owner-only host directories with each container's credential files and the rendered realm; candidate.ps1 writes them with synthetic values. Terraform never receives a credential."
  type = object({
    postgres = string
    garage   = string
    keycloak = string
    realm    = string
    server   = string
    worker   = string
  })
}
