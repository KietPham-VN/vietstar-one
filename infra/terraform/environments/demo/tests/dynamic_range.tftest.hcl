# Which addresses of the instance network the engine may give out (dynamic_range), and that every fixed one stays
# out of its reach. Plans the whole root with a mocked Docker provider, as edge_forwarders.tftest.hcl does; the
# refusals themselves are tested in modules/network/tests, and that every ipv4_address of the root is one of
# local.address in infra/scripts/tests/demo-start-order.tests.ps1.
# Run: terraform -chdir=infra/terraform/environments/demo test

mock_provider "docker" {}

variables {
  name_prefix      = "vietstar-one-demo-tftest"
  instance_purpose = "verify"
  subnet           = "172.31.249.0/24"
  http_port        = 18990
  public_url       = "https://demo.example.ts.net"
  live_directory   = "/nonexistent/live"
  images = {
    backend  = "example.invalid/backend:local-test"
    web      = "example.invalid/web:local-test"
    keycloak = "example.invalid/keycloak:local-test"
  }
  secret_directories = {
    postgres = "/nonexistent/postgres"
    garage   = "/nonexistent/garage"
    server   = "/nonexistent/server"
    worker   = "/nonexistent/worker"
    keycloak = "/nonexistent/keycloak"
    realm    = "/nonexistent/realm"
  }
}

run "an_instance_without_the_setting_keeps_its_network" {
  command = plan

  assert {
    condition     = local.dynamic_range == null
    error_message = "Without dynamic_range the network must be asked for without a range: anything else replaces an existing instance's network."
  }
}

run "the_range_is_the_upper_half_and_holds_no_fixed_address" {
  command = plan

  variables {
    dynamic_range = true
  }

  assert {
    condition     = local.dynamic_range == "172.31.249.128/25"
    error_message = "The range must be the upper half of the subnet."
  }
  assert {
    condition     = length(local.address) >= 3 && alltrue([for address in values(local.address) : startswith(address, "172.31.249.") && tonumber(split(".", address)[3]) > 0 && tonumber(split(".", address)[3]) < 128])
    error_message = "Every fixed address must be in the subnet and below the range."
  }
  assert {
    condition     = one(docker_container.pod.networks_advanced).ipv4_address == "172.31.249.20"
    error_message = "The pod keeps its fixed address."
  }
}

run "accepts_a_trusted_peer_below_the_range" {
  command = plan

  variables {
    dynamic_range   = true
    edge_forwarders = ["172.31.249.1/32", "172.31.249.127/32"]
  }
}

run "refuses_a_trusted_peer_in_the_range" {
  command = plan

  variables {
    dynamic_range   = true
    edge_forwarders = ["172.31.249.128/32"]
  }

  expect_failures = [var.edge_forwarders]
}

run "keeps_accepting_that_peer_without_the_range" {
  command = plan

  variables {
    edge_forwarders = ["172.31.249.128/32"]
  }
}
