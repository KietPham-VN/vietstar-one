terraform {
  required_version = "= 1.17.3"

  # Local state outside the repository, in an owner-only directory chosen by
  # infra/scripts/demo.ps1 at init (-backend-config path and workspace_dir).
  # One workspace per instance; it never shares state with environments/local.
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
