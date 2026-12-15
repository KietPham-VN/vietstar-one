# The Cloudflare Tunnel connector reads its token from a file mounted
# read-only at /run/secrets (TUNNEL_TOKEN_FILE), so the token is not in the
# container's environment, in docker inspect, or in the DEMO root's state and
# plans (audit finding SEC-03). The module has no variable that could carry it.
# Plans with a mocked Docker provider.
# Run: terraform -chdir=infra/terraform/modules/cloudflared test

mock_provider "docker" {}

variables {
  name_prefix      = "vietstar-one-test"
  network_name     = "vietstar-one-test-network"
  labels           = {}
  image            = "cloudflare/cloudflared:test"
  secret_directory = "/state/test/mounted-secrets/cloudflared"
}

run "the_token_is_a_mounted_file" {
  command = plan

  assert {
    condition     = contains(docker_container.cloudflared.env, "TUNNEL_TOKEN_FILE=/run/secrets/tunnel_token")
    error_message = "The connector must read its token from /run/secrets/tunnel_token."
  }

  assert {
    condition = length([
      for entry in docker_container.cloudflared.env : entry if startswith(entry, "TUNNEL_TOKEN=")
    ]) == 0
    error_message = "The token may not be part of the container environment."
  }

  assert {
    condition = length([
      for argument in docker_container.cloudflared.command : argument if argument == "--token"
    ]) == 0
    error_message = "The token may not be passed on the command line."
  }

  assert {
    condition = length([
      for mount in docker_container.cloudflared.mounts : mount
      if mount.type == "bind" && mount.target == "/run/secrets" && mount.read_only && mount.source == var.secret_directory
    ]) == 1
    error_message = "The token directory must be mounted read-only at /run/secrets."
  }

  assert {
    condition     = docker_container.cloudflared.read_only && docker_container.cloudflared.user == "65532:65532"
    error_message = "The connector keeps a read-only root filesystem and its non-root user."
  }
}
