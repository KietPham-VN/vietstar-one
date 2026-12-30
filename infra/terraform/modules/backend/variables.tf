variable "name_prefix" {
  type = string
}

variable "network_name" {
  type = string
}

variable "labels" {
  type = map(string)
}

variable "pod_container" {
  description = "ID of the pause container whose network namespace the servers join (it holds their fixed address)."
  type        = string
}

variable "slots" {
  description = "The deployment slots (blue, green) that run a server: each slot's backend image and its HTTP (gRPC-Web, API, media) and native gRPC ports in the pod. Images are a digest (repo@sha256:...), an immutable commit tag or a local build tag, never `latest`."
  type = map(object({
    image     = string
    http_port = number
    grpc_port = number
  }))

  validation {
    condition     = length(var.slots) > 0 && alltrue([for name, slot in var.slots : contains(["blue", "green"], name)])
    error_message = "slots must name at least one of blue and green."
  }

  validation {
    condition     = alltrue([for slot in var.slots : !can(regex(":latest$", slot.image)) && can(regex("(@sha256:[0-9a-f]{64}$|:sha-[0-9a-f]{7,40}$|:local-[a-z0-9.-]+$)", slot.image))])
    error_message = "Use an immutable reference: repo@sha256:<digest>, repo:sha-<commit> or a local build tag repo:local-<name>."
  }

  validation {
    condition     = length(distinct(flatten([for slot in var.slots : [slot.http_port, slot.grpc_port]]))) == 2 * length(var.slots)
    error_message = "Slots share the pod's network namespace: every port must be distinct."
  }
}

variable "worker_image" {
  description = "Backend image of the single worker: the active release's."
  type        = string

  validation {
    condition     = !can(regex(":latest$", var.worker_image)) && can(regex("(@sha256:[0-9a-f]{64}$|:sha-[0-9a-f]{7,40}$|:local-[a-z0-9.-]+$)", var.worker_image))
    error_message = "Use an immutable reference: repo@sha256:<digest>, repo:sha-<commit> or a local build tag repo:local-<name>."
  }
}

variable "public_url" {
  description = "Public https origin, e.g. https://host.tailnet.ts.net"
  type        = string

  validation {
    condition     = can(regex("^https://[a-z0-9.-]+(:[0-9]+)?$", var.public_url))
    error_message = "public_url must be a lowercase https origin without a path."
  }
}

variable "trusted_proxies" {
  description = "Addresses whose X-Forwarded-For the server reads (the edge proxy)."
  type        = list(string)
}

variable "realm" {
  description = "Keycloak realm of the application (never master)."
  type        = string
  default     = "vietstar"

  validation {
    condition     = var.realm != "master" && can(regex("^[a-z0-9-]{1,64}$", var.realm))
    error_message = "realm must be a lowercase realm name other than master."
  }
}

variable "keycloak_internal_url" {
  description = "Keycloak origin on the internal network, for OIDC discovery, keys, token calls and provisioning. Plain HTTP only to a container alias (no dots)."
  type        = string
  default     = "http://keycloak:8080"

  validation {
    condition     = can(regex("^(https://[a-z0-9.-]+|http://[a-z0-9-]+)(:[0-9]+)?$", var.keycloak_internal_url))
    error_message = "keycloak_internal_url must be an origin: https, or http to a container alias without dots."
  }
}

variable "oidc_client_id" {
  type    = string
  default = "vietstar-web"
}

variable "provisioner_client_id" {
  type    = string
  default = "vietstar-provisioner"
}

variable "s3_endpoint" {
  description = "Garage S3 in the pod, e.g. http://127.0.0.1:3900 (plain HTTP is accepted on loopback only)."
  type        = string
  default     = "http://127.0.0.1:3900"
}

variable "s3_bucket" {
  type = string
}

variable "s3_region" {
  type    = string
  default = "garage"
}

variable "secret_directories" {
  description = <<-EOT
    Owner-only host directories mounted read-only at /run/secrets. server:
    database_url, oidc_client_secret, data_protection_key, s3_access_key_id,
    s3_secret_access_key. worker: database_url, keycloak_provisioner_secret.
    UID 1654 must be able to read the files.
  EOT
  type = object({
    server = string
    worker = string
  })
}

variable "database_pool_size" {
  type    = number
  default = 8
}

variable "media_sweep" {
  type    = bool
  default = true
}

variable "outbox_retention_hours" {
  type    = number
  default = 168
}

variable "server_memory" {
  description = "MiB. Two concurrent photograph jobs of up to 50 MP need about 300 MiB each."
  type        = number
  default     = 1024
}

variable "server_cpus" {
  type    = string
  default = "2"
}

variable "worker_memory" {
  type    = number
  default = 192
}

variable "worker_cpus" {
  type    = string
  default = "0.5"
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

variable "container_runtime" {
  type    = string
  default = "docker"
}

variable "capabilities_to_drop" {
  type    = list(string)
  default = ["ALL"]
}
