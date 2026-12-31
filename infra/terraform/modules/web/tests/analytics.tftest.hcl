# The website has Google Analytics only where an environment names its measurement id, and an existing environment's
# container does not change (an empty setting would replace it).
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
    condition     = length([for entry in docker_container.web["blue"].env : entry if strcontains(entry, "ANALYTICS")]) == 0
    error_message = "Without analytics_measurement_id the renderer must have no analytics setting."
  }
}

run "on_where_named" {
  command = plan

  variables {
    analytics_measurement_id = "G-TEST123456"
  }

  assert {
    condition     = contains(docker_container.web["blue"].env, "VIETSTAR_ANALYTICS_ID=G-TEST123456")
    error_message = "The renderer must receive the measurement id."
  }
}

run "a_measurement_id_only" {
  command = plan

  variables {
    analytics_measurement_id = "GTM-ABC123"
  }

  expect_failures = [var.analytics_measurement_id]
}
