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
  description = "Real SMTP relay settings, or null (activation and reset email disabled)."
  type = object({
    url  = string
    from = string
  })
  default   = null
  sensitive = true
}

variable "secret_directories" {
  description = "Owner-only host directories holding the server's and the worker's credential files; demo.ps1 writes them and passes this variable."
  type = object({
    server = string
    worker = string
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

# --- Secrets (secrets.<workspace>.tfvars.json) --------------------------------

variable "postgres_password" {
  type      = string
  sensitive = true

  validation {
    condition     = length(var.postgres_password) >= 16 && !can(regex("[\r\n\u0000]", var.postgres_password))
    error_message = "The PostgreSQL password must contain at least 16 characters and no line breaks or NUL bytes."
  }
}

variable "garage_rpc_secret" {
  type      = string
  sensitive = true

  validation {
    condition     = can(regex("^[0-9a-f]{64}$", var.garage_rpc_secret))
    error_message = "The Garage RPC secret must be 64 lowercase hexadecimal characters."
  }
}

variable "garage_admin_token" {
  type      = string
  sensitive = true

  validation {
    condition     = can(regex("^[0-9a-f]{64}$", var.garage_admin_token))
    error_message = "The Garage admin token must be 64 lowercase hexadecimal characters."
  }
}

variable "garage_access_key" {
  type      = string
  sensitive = true

  validation {
    condition     = can(regex("^GK[0-9a-f]{32}$", var.garage_access_key))
    error_message = "The Garage access key must start with GK followed by 32 lowercase hexadecimal characters."
  }
}

variable "garage_secret_key" {
  type      = string
  sensitive = true

  validation {
    condition     = can(regex("^[0-9a-f]{64}$", var.garage_secret_key))
    error_message = "The Garage S3 secret must be 64 lowercase hexadecimal characters."
  }
}
