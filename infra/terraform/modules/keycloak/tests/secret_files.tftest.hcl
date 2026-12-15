# Keycloak reads its credentials (the database password) from keycloak.conf in
# a directory mounted read-only at /run/secrets, through the documented
# --config-file option, so no credential is in the container's environment, its
# command line, docker inspect or Terraform's state and plans.
# Plans with a mocked Docker provider; nothing is created.
# Run: terraform -chdir=infra/terraform/modules/keycloak test

mock_provider "docker" {}

variables {
  name_prefix      = "vietstar-one-test"
  network_name     = "vietstar-one-test-network"
  labels           = {}
  image            = "vietstar-one-keycloak:local-test"
  public_url       = "https://demo.example.test"
  trusted_proxies  = ["172.30.0.2"]
  secret_directory = "/state/test/mounted-secrets/keycloak"
}

run "secrets_are_a_mounted_config_file" {
  command = plan

  assert {
    condition     = contains(docker_container.keycloak.command, "--config-file=/run/secrets/keycloak.conf")
    error_message = "Keycloak must read its credentials from /run/secrets/keycloak.conf."
  }

  assert {
    condition = length([
      for entry in docker_container.keycloak.env : entry
      if can(regex("(PASSWORD|SECRET|TOKEN|_KEY)=", entry))
    ]) == 0
    error_message = "No credential may be part of the container environment."
  }

  assert {
    condition = length([
      for argument in docker_container.keycloak.command : argument
      if can(regex("(?i)(password|secret|token)=", argument))
    ]) == 0
    error_message = "No credential may be passed on the command line."
  }

  assert {
    condition = length([
      for mount in docker_container.keycloak.mounts : mount
      if mount.type == "bind" && mount.target == "/run/secrets" && mount.read_only && mount.source == var.secret_directory
    ]) == 1
    error_message = "The credential directory must be mounted read-only at /run/secrets."
  }

  assert {
    condition     = docker_container.keycloak.user == "1000:0" && anytrue([for caps in docker_container.keycloak.capabilities : contains(caps.drop, "ALL")])
    error_message = "Keycloak must run as the image's non-root user with every capability dropped."
  }
}
