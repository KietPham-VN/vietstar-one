# PostgreSQL reads its password from a file mounted read-only at /run/secrets
# (POSTGRES_PASSWORD_FILE), so no credential is in the container's
# environment, in docker inspect or in Terraform's state and plans.
# Plans with a mocked Docker provider; nothing is created.
# Run: terraform -chdir=infra/terraform/modules/postgres test

mock_provider "docker" {}

variables {
  name_prefix      = "vietstar-one-test"
  network_name     = "vietstar-one-test-network"
  labels           = {}
  host_ip          = "127.0.0.1"
  host_port        = null
  database         = "vietstar"
  user             = "vietstar"
  secret_directory = "/state/test/mounted-secrets/postgres"
}

run "password_is_a_mounted_file" {
  command = plan

  assert {
    condition     = contains(docker_container.postgres.env, "POSTGRES_PASSWORD_FILE=/run/secrets/postgres_password")
    error_message = "PostgreSQL must read its password from /run/secrets."
  }

  assert {
    condition     = length([for entry in docker_container.postgres.env : entry if startswith(entry, "POSTGRES_PASSWORD=")]) == 0
    error_message = "No password may be part of the container environment."
  }

  assert {
    condition = length([
      for mount in docker_container.postgres.mounts : mount
      if mount.type == "bind" && mount.target == "/run/secrets" && mount.read_only && mount.source == var.secret_directory
    ]) == 1
    error_message = "The credential directory must be mounted read-only at /run/secrets."
  }

  assert {
    condition     = strcontains(join(" ", docker_container.postgres.healthcheck[0].test), "$POSTGRES_PASSWORD_FILE")
    error_message = "The health check must read the password from the mounted file."
  }

  assert {
    condition     = !docker_container.postgres.remove_volumes
    error_message = "Replacing the container must keep its data volume."
  }
}
