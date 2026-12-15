# The server and the worker read every credential from files mounted read-only
# at /run/secrets (the NAME_FILE form of each setting), so no credential is in
# a container's environment, in docker inspect or in Terraform's state and
# plans, and each process mounts only its own directory.
# Plans with a mocked Docker provider; nothing is created.
# Run: terraform -chdir=infra/terraform/modules/backend test

mock_provider "docker" {}

variables {
  name_prefix     = "vietstar-one-test"
  network_name    = "vietstar-one-test-network"
  labels          = {}
  pod_container   = "pod-container-id"
  image           = "vietstar-one-backend:local-test"
  public_url      = "https://demo.example.test"
  trusted_proxies = ["172.30.0.2"]
  s3_bucket       = "vietstar-media"
  secret_directories = {
    server = "/state/test/mounted-secrets/server"
    worker = "/state/test/mounted-secrets/worker"
  }
}

run "secrets_are_mounted_files" {
  command = plan

  assert {
    condition = alltrue([
      for entry in [
        "DATABASE_URL_FILE=/run/secrets/database_url",
        "VIETSTAR_OIDC_CLIENT_SECRET_FILE=/run/secrets/oidc_client_secret",
        "VIETSTAR_DATA_PROTECTION_KEY_FILE=/run/secrets/data_protection_key",
        "VIETSTAR_S3_ACCESS_KEY_ID_FILE=/run/secrets/s3_access_key_id",
        "VIETSTAR_S3_SECRET_ACCESS_KEY_FILE=/run/secrets/s3_secret_access_key",
      ] : contains(docker_container.server.env, entry)
    ])
    error_message = "The server must read its database URL, OIDC client secret, key-ring key and S3 keys from /run/secrets."
  }

  assert {
    condition = alltrue([
      for entry in [
        "DATABASE_URL_FILE=/run/secrets/database_url",
        "VIETSTAR_KEYCLOAK_PROVISIONER_SECRET_FILE=/run/secrets/keycloak_provisioner_secret",
      ] : contains(docker_container.worker.env, entry)
    ])
    error_message = "The worker must read its database URL and provisioner secret from /run/secrets."
  }

  assert {
    condition = length([
      for entry in setunion(docker_container.server.env, docker_container.worker.env) : entry
      if can(regex("(SECRET|PASSWORD|TOKEN|_KEY|_KEY_ID|DATABASE_URL)=", entry))
    ]) == 0
    error_message = "A credential setting must use its _FILE form; no credential may be part of a container environment."
  }

  assert {
    condition = length([
      for mount in docker_container.server.mounts : mount
      if mount.type == "bind" && mount.target == "/run/secrets" && mount.read_only && mount.source == var.secret_directories.server
      ]) == 1 && length([
      for mount in docker_container.worker.mounts : mount
      if mount.type == "bind" && mount.target == "/run/secrets" && mount.read_only && mount.source == var.secret_directories.worker
    ]) == 1
    error_message = "The server and the worker must each mount their own credential directory read-only at /run/secrets."
  }

  assert {
    condition = alltrue([
      for container in [docker_container.server, docker_container.worker] :
      container.read_only && container.user == "1654:1654"
    ])
    error_message = "Both containers must run read-only as the image's non-root user 1654."
  }
}
