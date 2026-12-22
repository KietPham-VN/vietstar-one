# The edge's CPU and memory limits come from the environment that uses the
# module; without them it keeps the small budget of local development.
# Plans with a mocked Docker provider; nothing is created.
# Run: terraform -chdir=infra/terraform/modules/caddy test

mock_provider "docker" {}

variables {
  name_prefix  = "vietstar-one-test"
  network_name = "vietstar-one-test-network"
  labels       = {}
  host_ip      = "127.0.0.1"
}

run "defaults_are_the_local_development_budget" {
  command = plan

  assert {
    condition     = docker_container.this.cpus == "0.25" && docker_container.this.memory == 64 && docker_container.this.memory_swap == 128
    error_message = "Without a budget the edge runs with 0.25 CPU and 64 MiB (swap to 128)."
  }
}

run "an_environment_sets_its_own_budget" {
  command = plan

  variables {
    cpus   = "1.0"
    memory = 96
  }

  assert {
    condition     = docker_container.this.cpus == "1.0" && docker_container.this.memory == 96 && docker_container.this.memory_swap == 192
    error_message = "The edge must run with the budget the environment passes."
  }
}

run "a_budget_that_is_not_a_positive_number_is_refused" {
  command = plan

  variables {
    cpus = "0"
  }

  expect_failures = [var.cpus]
}

run "a_memory_limit_too_small_to_start_is_refused" {
  command = plan

  variables {
    memory = 8
  }

  expect_failures = [var.memory]
}
