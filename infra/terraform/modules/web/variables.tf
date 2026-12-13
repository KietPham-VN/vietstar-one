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
  description = "Web image reference: a digest (repo@sha256:...), an immutable commit tag or a local build tag. Never `latest`."
  type        = string

  validation {
    condition     = !can(regex(":latest$", var.image)) && can(regex("(@sha256:[0-9a-f]{64}$|:sha-[0-9a-f]{7,40}$|:local-[a-z0-9.-]+$)", var.image))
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

variable "api_internal_url" {
  description = "Backend HTTP listener on the internal network (gRPC-Web for server-side rendering)."
  type        = string
  default     = "http://server:8000"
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
