# Optional tailnet-wide settings for the DEMO device. DISABLED: nothing here
# is applied unless the owner sets enabled = true and provides an OAuth
# client through the environment (TAILSCALE_OAUTH_CLIENT_ID,
# TAILSCALE_OAUTH_CLIENT_SECRET, TAILSCALE_TAILNET). Never commit those.
#
# The access policy itself is NOT managed here: tailscale_acl replaces the
# whole policy file, including rules unrelated to Vietstar. The policy
# fragment to merge by hand is in docs/deployment/tailscale.md.

terraform {
  required_version = "= 1.17.3"

  required_providers {
    tailscale = {
      source  = "tailscale/tailscale"
      version = "= 0.30.0"
    }
  }
}

provider "tailscale" {
  # Credentials come from the environment only.
}

variable "enabled" {
  description = "Apply the tailnet changes below. Requires explicit owner approval."
  type        = bool
  default     = false
}

variable "device_hostname" {
  description = "MagicDNS host name of the DEMO device (the first label of <device>.<tailnet>.ts.net)."
  type        = string
  default     = ""

  validation {
    condition     = var.device_hostname == "" || can(regex("^[a-z0-9-]{1,63}$", var.device_hostname))
    error_message = "device_hostname is the first DNS label of the device name."
  }
}

variable "device_tags" {
  description = "Tags for the DEMO device. They must exist in the policy's tagOwners first; tagging removes the device's user identity."
  type        = list(string)
  default     = ["tag:vietstar-demo"]
}

data "tailscale_device" "demo" {
  count    = var.enabled ? 1 : 0
  hostname = var.device_hostname
}

resource "tailscale_device_tags" "demo" {
  count     = var.enabled ? 1 : 0
  device_id = data.tailscale_device.demo[0].node_id
  tags      = var.device_tags
}

output "enabled" {
  value = var.enabled
}
