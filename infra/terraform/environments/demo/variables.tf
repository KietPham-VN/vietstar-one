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

variable "dynamic_range" {
  description = "Whether the engine gives containers without a fixed address one from the subnet's upper half only. demo:init sets it for a new instance. False, the default, keeps the network of an instance from before it: switching it replaces the network, which no ordinary action does."
  type        = bool
  default     = false
}

variable "edge_forwarders" {
  description = "Peers of the edge that may name the client in X-Forwarded-For, each one IPv4 host of the subnet in CIDR form (\"172.31.250.1/32\"). Null derives the one peer the engine delivers the loopback port's connections from (modules/caddy, published_port_peer). Set it only for an engine that delivers them from elsewhere, after measuring, or to add a connector with a fixed address beside that peer (vietstar-docs:demo-runbook)."
  type        = list(string)
  default     = null

  # Null is the only way to say "derive it": a list that trusts nobody would
  # put every client behind one address and one lead limit.
  validation {
    condition     = var.edge_forwarders == null || length(var.edge_forwarders == null ? [] : var.edge_forwarders) > 0
    error_message = "edge_forwarders must name at least one peer; leave it out (null) to trust the engine's port forwarder."
  }

  # One host each, written exactly: no range however small, no bare address,
  # no host name, no blank and no IPv6 (the instance network is an IPv4 /24
  # and every peer of the edge is on it).
  validation {
    condition = alltrue([
      for peer in(var.edge_forwarders == null ? [] : var.edge_forwarders) :
      peer != null && can(regex("^[0-9]{1,3}(\\.[0-9]{1,3}){3}/32$", peer)) && try(cidrhost(peer, 0) == split("/", peer)[0], false)
    ])
    error_message = "edge_forwarders must list single IPv4 hosts as a.b.c.d/32: a wider prefix (a range), a bare address, a host name, an IPv6 address, octets with leading zeros or blank text is refused."
  }

  # A peer of the edge is a host of the instance network: not an outside
  # address, and not the network or broadcast address.
  validation {
    condition = alltrue([
      for peer in(var.edge_forwarders == null ? [] : var.edge_forwarders) :
      try(cidrsubnet("${split("/", peer)[0]}/24", 0, 0) == cidrsubnet(var.subnet, 0, 0) && !contains([cidrhost(var.subnet, 0), cidrhost(var.subnet, 255)], cidrhost(peer, 0)), false)
    ])
    error_message = "edge_forwarders must be hosts inside subnet: an address outside the instance network, or its network or broadcast address, is never a peer of the edge."
  }

  # The edge believes what a peer says about the client, so no other container
  # may ever be given its address.
  validation {
    condition = !var.dynamic_range || alltrue([
      for peer in(var.edge_forwarders == null ? [] : var.edge_forwarders) :
      try(cidrhost("${split("/", peer)[0]}/25", 0) != cidrhost(cidrsubnet(var.subnet, 1, 1), 0), true)
    ])
    error_message = "edge_forwarders must be outside the dynamic range (the upper half of subnet): the engine could give a trusted peer's address to any container."
  }

  # The engine's port forwarder and one connector are every peer a documented
  # path has; a longer or repeated list is a mistake to look at.
  validation {
    condition     = length(var.edge_forwarders == null ? [] : var.edge_forwarders) <= 2 && length(distinct(var.edge_forwarders == null ? [] : var.edge_forwarders)) == length(var.edge_forwarders == null ? [] : var.edge_forwarders)
    error_message = "edge_forwarders takes at most two peers, each once."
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

variable "images" {
  description = "The release's three images (demo.ps1 resolves them to digests): repo-<name>@sha256:<digest>, or local builds repo-<name>:local-<tag>."
  type = object({
    backend  = string
    web      = string
    keycloak = string
  })
}

variable "slots" {
  description = "Blue-green deployment slots (vietstar-docs:blue-green): the backend and web images each running slot serves. demo.ps1 sets it; null runs var.images in blue (plan previews, instances from before blue-green)."
  type = map(object({
    backend = string
    web     = string
  }))
  default = null

  validation {
    condition     = var.slots == null || (length(coalesce(var.slots, {})) > 0 && alltrue([for name, slot in coalesce(var.slots, {}) : contains(["blue", "green"], name)]))
    error_message = "slots must name blue, green or both."
  }
}

variable "live_directory" {
  description = "Directory with the files live and preview, each naming a slot; Caddy reads them on every request and demo.ps1 replaces them to switch."
  type        = string
}

variable "preview_port" {
  description = "Loopback port of the edge's preview listener, which serves the slot a deploy validates before the switch; null publishes none."
  type        = number
  default     = null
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
  description = "Sender of Keycloak's email (activation, password reset), or null (email disabled). demo.ps1 writes it with the relay URL into the realm file; Terraform does not use it."
  type = object({
    url  = optional(string)
    from = string
  })
  default = null
}

variable "secret_directories" {
  description = "Owner-only host directories holding each container's credential files; demo.ps1 writes them from the instance's secrets file and passes this variable. Terraform never receives a credential. cloudflared is set only when the secrets hold cloudflare_tunnel_token, and runs the tunnel connector."
  type = object({
    postgres    = string
    garage      = string
    server      = string
    worker      = string
    keycloak    = string
    realm       = string
    cloudflared = optional(string)
  })
}

variable "test_mailbox_port" {
  description = "Verification instances only: loopback port of a private test mailbox's web UI (its SMTP port is the next one). Keycloak sends its email there."
  type        = number
  default     = null
}

variable "media_sweep" {
  type    = bool
  default = false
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
  default = 192
}

variable "keycloak_memory" {
  description = "MiB. The tested configuration (peak 588 MiB under concurrent sign-ins); not lowered (vietstar-docs:benchmarks-05-6)."
  type        = number
  default     = 768
}

variable "web_memory" {
  type    = number
  default = 256
}

# The edge's budget is the laptop's (owner decision of 2026-12-22, measured in
# vietstar-docs:performance-phase-2-results): at 0.25 CPU the edge
# was the first limit of every request. A host with two cores sets
# caddy_cpus = "0.5" in its settings file, so the server and PostgreSQL keep
# their share (vietstar-docs:capacity-report).
variable "caddy_memory" {
  description = "MiB. The edge peaked at 58 MiB of 64 under load."
  type        = number
  default     = 96
}

variable "caddy_cpus" {
  description = "CPU limit of the edge, as Docker's --cpus value."
  type        = string
  default     = "1.0"
}

variable "postgres_image" {
  description = "Set by task demo:postgres-rollback only: the previous PostgreSQL image, to return to its data volume after an upgrade. Null uses the pin in infra/config/images.json."
  type        = string
  default     = null
  nullable    = true
}

variable "slot_releases" {
  description = "The release each slot runs, as demo.ps1 recorded it; for outputs only."
  type        = map(string)
  default     = {}
}

variable "release" {
  description = "The release the images come from, as deployed (repo:sha-<commit> or repo:local-<tag>); recorded by demo.ps1 for status and history."
  type        = string
  default     = null
}

variable "otlp_endpoint" {
  description = "The monitoring collector as the containers reach it (http://telemetry:4318), or null to export no telemetry."
  type        = string
  default     = null
}

variable "browser_telemetry_sample" {
  description = "Share of page views (0 to 1) that report Core Web Vitals and failed calls, or null to collect nothing from browsers (vietstar-docs:monitoring)."
  type        = number
  default     = null

  validation {
    condition     = var.browser_telemetry_sample == null ? true : var.browser_telemetry_sample >= 0 && var.browser_telemetry_sample <= 1
    error_message = "browser_telemetry_sample must be between 0 and 1."
  }
}

variable "analytics_measurement_id" {
  description = "Google Analytics 4 measurement id of the website (G-...), or null: no banner, no privacy page and nothing of Google."
  type        = string
  default     = null

  validation {
    condition     = var.analytics_measurement_id == null ? true : can(regex("^G-[A-Z0-9]{4,20}$", var.analytics_measurement_id))
    error_message = "analytics_measurement_id must be a GA4 measurement id, such as G-ABCDE12345."
  }
}

variable "container_runtime" {
  description = "The engine behind docker_host, recorded per instance by demo.ps1 (ADR 0017). Podman gets the provider attributes that its compatibility API reads back."
  type        = string
  default     = "docker"

  validation {
    condition     = contains(["docker", "podman"], var.container_runtime)
    error_message = "Use docker or podman."
  }
}

variable "capabilities_to_drop" {
  description = "Capabilities the hardened containers drop: ALL on Docker; on Podman its default bounding set, which it reports instead of ALL. The smoke test checks that the effective bounding set is empty."
  type        = list(string)
  default     = ["ALL"]
}