terraform {
  required_version = "= 1.17.3"

  # Local state outside the repository, in the owner-only candidate state
  # directory chosen by infra/scripts/candidate.ps1 at init. It never shares
  # state with environments/local or environments/demo.
  backend "local" {}

  required_providers {
    docker = {
      source  = "kreuzwerker/docker"
      version = "= 4.7.0"
    }
  }
}

provider "docker" {
  context = var.docker_context
  host    = var.docker_host
}
