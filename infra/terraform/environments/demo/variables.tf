# DEMO environment: a production-configured Vietstar One instance on this
# machine, fully separate from the local development stack (own state,
# network, containers, volumes and secrets). Inputs come from
#   demo.<workspace>.tfvars.json     non-secret settings (git-ignored)
#   secrets.<workspace>.tfvars.json  generated secrets (git-ignored, owner-only)
# both written by infra/scripts/demo.ps1. See demo.tfvars.example.

variable "docker_context" {
  type    = string
  default = null
}

variable "docker_host" {
  type    = string
  default = null
}

variable "name_prefix" {
  description = "Docker resource prefix; one per Terraform workspace."
  type        = string

  validation {
    condition     = can(regex("^vietstar-one-demo(-[a-z0-9]{1,16})?$", var.name_prefix))
    error_message = "name_prefix must be vietstar-one-demo or vietstar-one-demo-<suffix>."
  }
}

variable "instance_purpose" {
  description = "demo (the real instance) or verify (disposable verification instance)."
  type        = string

  validation {
    condition     = contains(["demo", "verify"], var.instance_purpose)
    error_message = "instance_purpose must be demo or verify."
  }
}

variable "subnet" {
  description = "Dedicated /24 for fixed container addresses; must not overlap other Docker networks or the tailnet."
  type        = string

  validation {
    condition     = can(cidrhost(var.subnet, 1)) && endswith(var.subnet, "/24")
    error_message = "subnet must be an IPv4 /24."
  }
}

variable "http_port" {
  description = "Loopback port of the demo Caddy; Tailscale Serve proxies to it."
  type        = number
}

variable "public_url" {
  description = "The https origin users reach, e.g. https://<device>.<tailnet>.ts.net"
  type        = string
}

variable "noindex" {
  description = "Send X-Robots-Tag: noindex on every response (private demos)."
  type        = bool
  default     = true
}

variable "image" {
  description = "Release image: repo@sha256:<digest> (preferred), repo:sha-<commit>, or a local build repo:local-<name>."
  type        = string
}

variable "postgres_database" {
  type    = string
  default = "vietstar_demo"
}

variable "postgres_user" {
  type    = string
  default = "vietstar_demo"
}

variable "smtp" {
  description = "Sender of activation and reset email, or null (email disabled). The relay URL reaches the server as a mounted file, not through Terraform; a url attribute in the settings file is ignored."
  type = object({
    url  = optional(string)
    from = string
  })
  default = null
}

variable "secret_directories" {
  description = "Owner-only host directories holding each container's credential files; demo.ps1 writes them from the instance's secrets file and passes this variable. Terraform never receives a credential."
  type = object({
    postgres = string
    garage   = string
    server   = string
    worker   = string
  })
}

variable "test_mailbox_port" {
  description = "Verification instances only: loopback port of a private test mailbox."
  type        = number
  default     = null
}

variable "media_sweep" {
  type    = bool
  default = false
}

variable "cloudflare_tunnel_token" {
  description = "Connector token of a remotely managed Cloudflare Tunnel; null keeps the connector off."
  type        = string
  default     = null
  sensitive   = true
}

variable "cloudflared_image" {
  type    = string
  default = "cloudflare/cloudflared:2026.12.0@sha256:cfe98613e211b393c5dd7dfd7adc4d302a16d87d7601b5f193edf343cc1e0254"
}

# --- Resource budget (MiB / CPUs) -------------------------------------------

variable "postgres_memory" {
  type    = number
  default = 384
}

variable "garage_memory" {
  type    = number
  default = 192
}

variable "server_memory" {
  description = "MiB. Two concurrent photo jobs of up to 50 MP need about 300 MiB each."
  type        = number
  default     = 1024
}

variable "worker_memory" {
  type    = number
  default = 128
}

variable "postgres_image" {
  description = "Set by task demo:postgres-rollback only: the previous PostgreSQL image, to return to its data volume after an upgrade. Null uses the pin in infra/config/images.json."
  type        = string
  default     = null
  nullable    = true
}
