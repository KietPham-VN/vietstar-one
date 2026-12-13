# Audit defect D13: the database URL percent-encodes user-info, so spaces
# and URL delimiters in a password survive. Plans with a mocked Docker
# provider; nothing is created. Run: terraform -chdir=infra/terraform/modules/application test

mock_provider "docker" {}

variables {
  name_prefix       = "vietstar-one-demo-test"
  network_name      = "vietstar-one-demo-test-network"
  labels            = {}
  image             = "ghcr.io/example/vietstar-one@sha256:0000000000000000000000000000000000000000000000000000000000000000"
  public_url        = "https://demo.example.ts.net"
  trusted_proxies   = ["172.30.0.10/32"]
  pod_container     = "pod"
  worker_ipv4       = "172.30.0.20"
  database_host     = "vietstar-one-demo-test-postgres"
  database_name     = "vietstar_demo"
  database_user     = "vietstar demo"
  database_password = "a b+c/d@e:f%g?h#i"
  s3_endpoint       = "http://127.0.0.1:3900"
  s3_bucket         = "vietstar-assets"
  s3_region         = "garage"
  s3_access_key     = "GKtest"
  s3_secret_key     = "secret"
  smtp              = null
}

run "user_info_is_percent_encoded" {
  command = plan

  assert {
    condition     = local.database_url == "postgresql://vietstar%20demo:a%20b%2Bc%2Fd%40e%3Af%25g%3Fh%23i@vietstar-one-demo-test-postgres:5432/vietstar_demo"
    error_message = "DATABASE_URL user-info is not percent-encoded."
  }

  assert {
    condition     = contains(docker_container.worker.env, "DATABASE_URL=${local.database_url}")
    error_message = "The worker does not receive the encoded DATABASE_URL."
  }
}

run "hex_passwords_are_unchanged" {
  command = plan

  variables {
    database_user     = "vietstar_demo"
    database_password = "0f3c9a1b2d4e5f60718293a4b5c6d7e8"
  }

  assert {
    condition     = local.database_url == "postgresql://vietstar_demo:0f3c9a1b2d4e5f60718293a4b5c6d7e8@vietstar-one-demo-test-postgres:5432/vietstar_demo"
    error_message = "Generated hex passwords must produce the same URL as before."
  }
}
