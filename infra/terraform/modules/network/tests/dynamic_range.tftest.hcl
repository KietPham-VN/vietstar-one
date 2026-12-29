# The dynamic range of an instance network: what the engine is asked for, and the fixed addresses it must not
# contain. Run by task test:terraform.

mock_provider "docker" {}

variables {
  name_prefix = "vietstar-one-test"
  labels      = {}
  subnet      = "172.30.0.0/24"
}

run "no_range_by_default" {
  command = plan

  assert {
    condition     = one(docker_network.local.ipam_config).ip_range == null && one(docker_network.local.ipam_config).gateway == "172.30.0.1"
    error_message = "Without dynamic_range the network is asked for as before: subnet and gateway only."
  }
}

run "range_beside_the_fixed_addresses" {
  command = plan

  variables {
    dynamic_range   = "172.30.0.128/25"
    fixed_addresses = ["172.30.0.1", "172.30.0.10", "172.30.0.20", "172.30.0.127"]
  }

  assert {
    condition     = one(docker_network.local.ipam_config).ip_range == "172.30.0.128/25" && one(docker_network.local.ipam_config).subnet == "172.30.0.0/24"
    error_message = "The network must carry the range inside the unchanged subnet."
  }
}

run "refuses_a_fixed_address_at_the_start_of_the_range" {
  command = plan

  variables {
    dynamic_range   = "172.30.0.128/25"
    fixed_addresses = ["172.30.0.10", "172.30.0.128"]
  }

  expect_failures = [docker_network.local]
}

run "refuses_a_fixed_address_at_the_end_of_the_range" {
  command = plan

  variables {
    dynamic_range   = "172.30.0.128/25"
    fixed_addresses = ["172.30.0.255"]
  }

  expect_failures = [docker_network.local]
}

run "refuses_a_fixed_address_outside_the_subnet" {
  command = plan

  variables {
    dynamic_range   = "172.30.0.128/25"
    fixed_addresses = ["172.30.1.10"]
  }

  expect_failures = [docker_network.local]
}

run "refuses_a_range_outside_the_subnet" {
  command = plan

  variables {
    dynamic_range = "172.30.1.128/25"
  }

  expect_failures = [docker_network.local]
}

run "refuses_a_range_larger_than_the_subnet" {
  command = plan

  variables {
    dynamic_range = "172.30.0.0/23"
  }

  expect_failures = [docker_network.local]
}
