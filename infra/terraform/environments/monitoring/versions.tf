terraform {
  required_version = "= 1.17.3"

  # Local state outside the repository, in the owner-only monitoring state
  # directory chosen by infra/scripts/monitoring.ps1. It shares no state with
  # the stack it watches, so either can be changed or removed without the other.
  backend "local" {}

  required_providers {
    docker = {
      source  = "kreuzwerker/docker"
      version = "= 4.7.0"
    }
  }
}

provider "docker" {
  host = var.docker_host
}
