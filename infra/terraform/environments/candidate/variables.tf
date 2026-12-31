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

# --- Edge budget -------------------------------------------------------------
# The defaults are DEMO's (environments/demo: caddy_memory, caddy_cpus), so the
# candidate tests the edge the release will run behind. A benchmark sets another
# budget for one instance through TF_VAR_edge_cpus and TF_VAR_edge_memory
# (vietstar-docs:application-development).

variable "edge_memory" {
  description = "MiB, the edge's memory limit."
  type        = number
  default     = 96
}

variable "edge_cpus" {
  description = "CPU limit of the edge, as Docker's --cpus value."
  type        = string
  default     = "1.0"
}

variable "tls_cpus" {
  description = "CPU limit of the TLS front. It stands in for Tailscale Serve, which runs on the DEMO host without a limit, so it gets the edge's budget and is not what a measurement should run into."
  type        = string
  default     = "1.0"
}

variable "tls_memory" {
  description = "Memory limit in MiB of the TLS front. 48 carries the Playwright flows and about 100 simulated users; a load test with more concurrent connections raises it with TF_VAR_tls_memory, since Tailscale Serve on the DEMO host has no such limit."
  type        = number
  default     = 48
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
  type    = string
  default = "docker"

  validation {
    condition     = contains(["docker", "podman"], var.container_runtime)
    error_message = "Use docker or podman."
  }
}

variable "capabilities_to_drop" {
  type    = list(string)
  default = ["ALL"]
}
