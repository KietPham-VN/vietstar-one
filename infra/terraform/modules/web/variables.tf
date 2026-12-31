variable "name_prefix" {
  type = string
}

variable "network_name" {
  type = string
}

variable "labels" {
  type = map(string)
}

variable "slots" {
  description = "The deployment slots (blue, green) that run a renderer: each slot's web image (a digest, an immutable commit tag or a local build tag, never `latest`) and its own slot's backend HTTP listener on the internal network (gRPC-Web for server-side rendering)."
  type = map(object({
    image            = string
    api_internal_url = string
  }))

  validation {
    condition     = length(var.slots) > 0 && alltrue([for name, slot in var.slots : contains(["blue", "green"], name)])
    error_message = "slots must name at least one of blue and green."
  }

  validation {
    condition     = alltrue([for slot in var.slots : !can(regex(":latest$", slot.image)) && can(regex("(@sha256:[0-9a-f]{64}$|:sha-[0-9a-f]{7,40}$|:local-[a-z0-9.-]+$)", slot.image))])
    error_message = "Use an immutable reference: repo@sha256:<digest>, repo:sha-<commit> or a local build tag repo:local-<name>."
  }
}

variable "public_url" {
  description = "Public https origin; its host is the only one the renderer answers besides loopback."
  type        = string

  validation {
    condition     = can(regex("^https://[a-z0-9.-]+(:[0-9]+)?$", var.public_url))
    error_message = "public_url must be a lowercase https origin without a path."
  }
}

variable "memory" {
  description = "MiB; V8's old space is limited to three quarters of it."
  type        = number
  default     = 256
}

variable "cpus" {
  type    = string
  default = "1"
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
}

variable "capabilities_to_drop" {
  type    = list(string)
  default = ["ALL"]
}
