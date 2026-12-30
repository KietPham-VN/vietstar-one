# The renderer tells the pages to measure themselves only where an environment asks for it, and an existing
# environment's container does not change (an empty setting would replace it).
# Plans with a mocked Docker provider; nothing is created.
# Run: terraform -chdir=infra/terraform/modules/web test

mock_provider "docker" {}

variables {
  name_prefix  = "vietstar-one-test"
  network_name = "vietstar-one-test-network"
  labels       = {}
  slots        = { blue = { image = "vietstar-one-web:local-test", api_internal_url = "http://app:8001" } }
  public_url   = "https://demo.example.test"
}

run "off_by_default" {
  command = plan

  assert {
    condition     = length([for entry in docker_container.web["blue"].env : entry if strcontains(entry, "TELEMETRY")]) == 0
    error_message = "Without browser_telemetry_sample the renderer must have no telemetry setting."
  }
}

run "on_where_asked" {
  command = plan

  variables {
    browser_telemetry_sample = 0.25
  }

  assert {
    condition     = contains(docker_container.web["blue"].env, "VIETSTAR_BROWSER_TELEMETRY_SAMPLE=0.25")
    error_message = "The renderer must receive the sample."
  }
}

# As plain digits, never as 1e-07: the renderer reads digits and a point.
run "a_small_share_keeps_its_digits" {
  command = plan

  variables {
    browser_telemetry_sample = 0.0000001
  }

  assert {
    condition     = contains(docker_container.web["blue"].env, "VIETSTAR_BROWSER_TELEMETRY_SAMPLE=0.0000001")
    error_message = "The renderer must receive a small share as plain digits."
  }
}

run "a_share_only" {
  command = plan

  variables {
    browser_telemetry_sample = 25
  }

  expect_failures = [var.browser_telemetry_sample]
}
