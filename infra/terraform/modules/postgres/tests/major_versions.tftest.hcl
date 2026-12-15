# Each PostgreSQL major version keeps its cluster on its own volume, in the
# image's own layout, so an upgrade never starts on the previous cluster's
# files and returning to the previous version finds them untouched.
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

run "version_18_uses_its_own_volume_and_layout" {
  command = plan

  variables {
    image = "postgres:18.7-alpine3.24"
  }

  assert {
    condition     = output.major_version == 18 && output.volume_name == "vietstar-one-test-postgres-18-data"
    error_message = "PostgreSQL 18 must run on <prefix>-postgres-18-data."
  }

  assert {
    condition = length([
      for mount in docker_container.postgres.mounts : mount
      if mount.type == "volume" && mount.source == "vietstar-one-test-postgres-18-data" && mount.target == "/var/lib/postgresql"
    ]) == 1
    error_message = "PostgreSQL 18 keeps PGDATA in /var/lib/postgresql/18/docker: its volume is mounted at /var/lib/postgresql."
  }
}

run "version_17_keeps_the_original_volume" {
  command = plan

  variables {
    image = "postgres:17.12-alpine3.24"
  }

  assert {
    condition     = output.major_version == 17 && output.volume_name == "vietstar-one-test-postgres-data"
    error_message = "PostgreSQL 17 must keep <prefix>-postgres-data."
  }

  assert {
    condition = length([
      for mount in docker_container.postgres.mounts : mount
      if mount.type == "volume" && mount.source == "vietstar-one-test-postgres-data" && mount.target == "/var/lib/postgresql/data"
    ]) == 1
    error_message = "PostgreSQL 17 keeps its data at the volume root, mounted at /var/lib/postgresql/data."
  }

  # Both volumes exist whatever the version, so switching never removes one.
  assert {
    condition     = docker_volume.data.name == "vietstar-one-test-postgres-data" && docker_volume.data_18.name == "vietstar-one-test-postgres-18-data"
    error_message = "Both data volumes must be part of every stack."
  }
}

run "an_unknown_major_version_is_refused" {
  command = plan

  variables {
    image = "postgres:19.1-alpine3.24"
  }

  expect_failures = [docker_container.postgres]
}
