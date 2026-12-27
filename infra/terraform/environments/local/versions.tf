terraform {
  required_version = "= 1.17.3"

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
