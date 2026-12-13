variable "name_prefix" {
  type = string
}

variable "network_name" {
  type = string
}

variable "labels" {
  type = map(string)
}

variable "image" {
  description = "Release image reference: a digest (repo@sha256:...) or an immutable commit tag. Never `latest`."
  type        = string

  validation {
    condition     = !can(regex(":latest$", var.image)) && can(regex("(@sha256:[0-9a-f]{64}$|:sha-[0-9a-f]{7,40}$|:local-[a-z0-9.-]+$)", var.image))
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
  description = "Addresses whose X-Forwarded-For the server reads: the edge proxy and the Docker port forwarder."
  type        = list(string)
}

variable "pod_container" {
  description = "ID of the container holding the network namespace the server shares with Garage."
  type        = string
}

variable "worker_ipv4" {
  type = string
}

variable "s3_endpoint" {
  type = string
}

variable "s3_bucket" {
  type = string
}

variable "s3_region" {
  type = string
}

variable "secret_directories" {
  description = <<-EOT
    Host directories mounted read-only at /run/secrets, so no credential is in
    the container environment or in docker inspect. server: database_url,
    s3_access_key_id, s3_secret_access_key and, with mail_from, smtp_url.
    worker: database_url. UID 65532 must be able to read the files (Docker
    Desktop exposes shared host files to every UID; on a Linux host give them
    to UID 65532 with mode 0400).
  EOT
  type = object({
    server = string
    worker = string
  })
}

variable "mail_from" {
  description = "Sender of activation and reset email, or null to disable email (the SMTP URL is the server's smtp_url secret file)."
  type        = string
  default     = null
}

variable "test_mailbox" {
  description = "Run a private test mailbox in the pod (verification instances only)."
  type        = bool
  default     = false
}

variable "log_filter" {
  type    = string
  default = "info"
}

variable "database_pool_size" {
  type    = number
  default = 8
}

variable "password_hash_concurrency" {
  type    = number
  default = 2
}

variable "media_sweep" {
  type    = bool
  default = false
}

variable "outbox_retention_hours" {
  type    = number
  default = 168
}

variable "server_memory" {
  description = "MiB. Two concurrent photo jobs of up to 50 MP need about 300 MiB each."
  type        = number
  default     = 1024
}

variable "server_cpus" {
  type    = string
  default = "2"
}

variable "worker_memory" {
  type    = number
  default = 128
}

variable "worker_cpus" {
  type    = string
  default = "0.5"
}
