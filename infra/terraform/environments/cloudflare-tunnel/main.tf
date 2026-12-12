# Optional public website through a Cloudflare Tunnel. DISABLED: nothing is
# created unless the owner sets enabled = true, owns the zone, and exports a
# scoped API token as CLOUDFLARE_API_TOKEN (Account: Cloudflare Tunnel Edit,
# Zone: DNS Edit, optionally Access: Apps and Policies Edit). Never commit it.
#
# The tunnel is remotely managed: the connector container (module
# cloudflared in the DEMO environment) only needs the token output below.
# See docs/deployment/cloudflare-tunnel.md before enabling: Caddy's trusted
# proxies and the instance public_url must change with it.

terraform {
  required_version = "= 1.17.3"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "= 5.30.0"
    }
  }
}

provider "cloudflare" {
  # API token from CLOUDFLARE_API_TOKEN only.
}

variable "enabled" {
  description = "Create the tunnel, its DNS record and the optional Access application. Requires explicit owner approval."
  type        = bool
  default     = false
}

variable "account_id" {
  type    = string
  default = ""
}

variable "zone_id" {
  type    = string
  default = ""
}

variable "hostname" {
  description = "Public host name, e.g. demo.example.vn (a zone the owner controls)."
  type        = string
  default     = ""
}

variable "origin" {
  description = "Service the connector forwards to, on the DEMO Docker network."
  type        = string
  default     = "http://vietstar-one-demo-caddy:8080"
}

variable "access_emails" {
  description = "When non-empty, a Cloudflare Access application admits only these e-mail addresses."
  type        = list(string)
  default     = []
}

check "inputs" {
  assert {
    condition     = !var.enabled || (var.account_id != "" && var.zone_id != "" && var.hostname != "")
    error_message = "account_id, zone_id and hostname are required when enabled."
  }
}

resource "cloudflare_zero_trust_tunnel_cloudflared" "demo" {
  count      = var.enabled ? 1 : 0
  account_id = var.account_id
  name       = "vietstar-one-demo"
  config_src = "cloudflare"
}

resource "cloudflare_zero_trust_tunnel_cloudflared_config" "demo" {
  count      = var.enabled ? 1 : 0
  account_id = var.account_id
  tunnel_id  = cloudflare_zero_trust_tunnel_cloudflared.demo[0].id
  config = {
    ingress = [
      { hostname = var.hostname, service = var.origin },
      { service = "http_status:404" },
    ]
  }
}

resource "cloudflare_dns_record" "demo" {
  count   = var.enabled ? 1 : 0
  zone_id = var.zone_id
  name    = var.hostname
  type    = "CNAME"
  content = "${cloudflare_zero_trust_tunnel_cloudflared.demo[0].id}.cfargotunnel.com"
  proxied = true
  ttl     = 1
}

resource "cloudflare_zero_trust_access_policy" "demo" {
  count      = var.enabled && length(var.access_emails) > 0 ? 1 : 0
  account_id = var.account_id
  name       = "vietstar-one-demo-viewers"
  decision   = "allow"
  include    = [for email in var.access_emails : { email = { email = email } }]
}

resource "cloudflare_zero_trust_access_application" "demo" {
  count            = var.enabled && length(var.access_emails) > 0 ? 1 : 0
  account_id       = var.account_id
  name             = "Vietstar One demo"
  type             = "self_hosted"
  domain           = var.hostname
  session_duration = "12h"
  policies         = [{ id = cloudflare_zero_trust_access_policy.demo[0].id, precedence = 1 }]
}

data "cloudflare_zero_trust_tunnel_cloudflared_token" "demo" {
  count      = var.enabled ? 1 : 0
  account_id = var.account_id
  tunnel_id  = cloudflare_zero_trust_tunnel_cloudflared.demo[0].id
}

output "tunnel_token" {
  description = "Connector token for the DEMO cloudflare_tunnel_token input."
  value       = var.enabled ? data.cloudflare_zero_trust_tunnel_cloudflared_token.demo[0].token : null
  sensitive   = true
}
