# Garage reads its RPC secret and admin token from files mounted read-only at
# /run/secrets (GARAGE_RPC_SECRET_FILE, GARAGE_ADMIN_TOKEN_FILE), so no
# credential is in the container's environment, in docker inspect or in
# Terraform's state and plans. Plans with a mocked Docker provider.
# Run: terraform -chdir=infra/terraform/modules/garage test

mock_provider "docker" {}

variables {
  name_prefix      = "vietstar-one-test"
  network_name     = "vietstar-one-test-network"
  labels           = {}
  host_ip          = "127.0.0.1"
  host_port        = null
  secret_directory = "/state/test/mounted-secrets/garage"
}

run "secrets_are_mounted_files" {
  command = plan

  assert {
    condition = alltrue([
      for entry in ["GARAGE_RPC_SECRET_FILE=/run/secrets/rpc_secret", "GARAGE_ADMIN_TOKEN_FILE=/run/secrets/admin_token"] :
      contains(docker_container.garage.env, entry)
    ])
    error_message = "Garage must read its RPC secret and admin token from /run/secrets."
  }

  assert {
    condition = length([
      for entry in docker_container.garage.env : entry
      if startswith(entry, "GARAGE_RPC_SECRET=") || startswith(entry, "GARAGE_ADMIN_TOKEN=")
    ]) == 0
    error_message = "No credential may be part of the container environment."
  }

  assert {
    condition = length([
      for mount in docker_container.garage.mounts : mount
      if mount.type == "bind" && mount.target == "/run/secrets" && mount.read_only && mount.source == var.secret_directory
    ]) == 1
    error_message = "The credential directory must be mounted read-only at /run/secrets."
  }

  assert {
    condition     = !docker_container.garage.remove_volumes
    error_message = "Replacing the container must keep its data volumes."
  }
}
