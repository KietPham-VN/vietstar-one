# The servers accept what pages measure only where an environment asks for it; the worker never needs to know.
# Plans with a mocked Docker provider; nothing is created.
# Run: terraform -chdir=infra/terraform/modules/backend test

mock_provider "docker" {}

variables {
  name_prefix   = "vietstar-one-test"
  network_name  = "vietstar-one-test-network"
  labels        = {}
  pod_container = "pod-container-id"
  slots = {
    blue  = { image = "vietstar-one-backend:local-test", http_port = 8001, grpc_port = 50051 }
    green = { image = "vietstar-one-backend:local-next", http_port = 8002, grpc_port = 50052 }
  }
  worker_image    = "vietstar-one-backend:local-test"
  public_url      = "https://demo.example.test"
  trusted_proxies = ["172.30.0.2"]
  s3_bucket       = "vietstar-media"
  secret_directories = {
    server = "/state/test/mounted-secrets/server"
    worker = "/state/test/mounted-secrets/worker"
  }
}

run "off_by_default" {
  command = plan

  assert {
    condition     = length([for entry in concat(tolist(docker_container.server["blue"].env), tolist(docker_container.worker.env)) : entry if strcontains(entry, "TELEMETRY")]) == 0
    error_message = "Without browser_telemetry_sample the server must have no telemetry setting."
  }
}

run "on_where_asked" {
  command = plan

  variables {
    browser_telemetry_sample = 0.25
  }

  assert {
    condition     = contains(docker_container.server["blue"].env, "VIETSTAR_BROWSER_TELEMETRY_SAMPLE=0.25")
    error_message = "The server must receive the sample."
  }
}

run "a_share_only" {
  command = plan

  variables {
    browser_telemetry_sample = 25
  }

  expect_failures = [var.browser_telemetry_sample]
}
