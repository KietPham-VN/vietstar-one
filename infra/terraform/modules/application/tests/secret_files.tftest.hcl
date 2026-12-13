# Audit item E-9: the server and the worker read their credentials from files
# mounted read-only at /run/secrets, so no credential is part of a
# container's environment (docker inspect). The URL itself is built and
# percent-encoded by demo.ps1 (audit defect D13; tests/common.tests.ps1).
# Plans with a mocked Docker provider; nothing is created.
# Run: terraform -chdir=infra/terraform/modules/application test

mock_provider "docker" {}

variables {
  name_prefix     = "vietstar-one-demo-test"
  network_name    = "vietstar-one-demo-test-network"
  labels          = {}
  image           = "ghcr.io/example/vietstar-one@sha256:0000000000000000000000000000000000000000000000000000000000000000"
  public_url      = "https://demo.example.ts.net"
  trusted_proxies = ["172.30.0.10/32"]
  pod_container   = "pod"
  worker_ipv4     = "172.30.0.20"
  s3_endpoint     = "http://127.0.0.1:3900"
  s3_bucket       = "vietstar-assets"
  s3_region       = "garage"
  secret_directories = {
    server = "/state/demo/test/mounted-secrets/server"
    worker = "/state/demo/test/mounted-secrets/worker"
  }
}

run "credentials_are_mounted_files" {
  command = plan

  assert {
    condition = alltrue([
      for name in ["DATABASE_URL_FILE=/run/secrets/database_url", "VIETSTAR_S3_ACCESS_KEY_ID_FILE=/run/secrets/s3_access_key_id", "VIETSTAR_S3_SECRET_ACCESS_KEY_FILE=/run/secrets/s3_secret_access_key"] :
      contains(docker_container.server.env, name)
    ])
    error_message = "The server must read its credentials from /run/secrets."
  }

  assert {
    condition     = contains(docker_container.worker.env, "DATABASE_URL_FILE=/run/secrets/database_url")
    error_message = "The worker must read DATABASE_URL from /run/secrets."
  }

  assert {
    condition = length([
      for line in setunion(docker_container.server.env, docker_container.worker.env) : line
      if can(regex("^(DATABASE_URL|VIETSTAR_S3_ACCESS_KEY_ID|VIETSTAR_S3_SECRET_ACCESS_KEY|VIETSTAR_SMTP_URL)=", line))
    ]) == 0
    error_message = "No credential may be passed as an environment value."
  }

  assert {
    condition = (
      one(docker_container.server.mounts).source == var.secret_directories.server &&
      one(docker_container.server.mounts).target == "/run/secrets" &&
      one(docker_container.server.mounts).read_only &&
      one(docker_container.worker.mounts).source == var.secret_directories.worker &&
      one(docker_container.worker.mounts).read_only
    )
    error_message = "Each container mounts only its own secret directory, read-only."
  }

  assert {
    condition     = !anytrue([for line in docker_container.server.env : startswith(line, "VIETSTAR_SMTP_URL_FILE=")])
    error_message = "Without mail_from the server gets no SMTP URL."
  }
}

run "email_reads_the_smtp_url_file" {
  command = plan

  variables {
    mail_from = "Vietstar One <no-reply@example.test>"
  }

  assert {
    condition     = contains(docker_container.server.env, "VIETSTAR_SMTP_URL_FILE=/run/secrets/smtp_url") && contains(docker_container.server.env, "VIETSTAR_MAIL_FROM=Vietstar One <no-reply@example.test>")
    error_message = "With mail_from the server reads the SMTP URL file."
  }
}
