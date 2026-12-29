# Who the DEMO edge trusts to name the client (vietstar-docs:demo-runbook, "Proxy
# trust and client addresses"): the rendered Caddyfile's trusted_proxies for
# each engine and for edge_forwarders, and every value edge_forwarders refuses.
# Plans the whole root with a mocked Docker provider; nothing is created and no
# secret is read. The peers themselves are measured on real engines by
# infra/scripts/tests/client-ip.tests.ps1 (task test:proxy:client-ip).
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

# --- What is trusted ---------------------------------------------------------

run "docker_trusts_the_gateway_alone" {
  command = plan

  assert {
    condition     = length(regexall("(?m)^\\s*trusted_proxies static 172\\.31\\.249\\.1/32$", module.caddy.caddyfile)) == 1
    error_message = "Without edge_forwarders a Docker instance trusts exactly the network gateway."
  }
  assert {
    condition     = length(regexall("trusted_proxies static", module.caddy.caddyfile)) == 1 && strcontains(module.caddy.caddyfile, "trusted_proxies_strict") && length(regexall("(?m)^\\s*client_ip_headers X-Forwarded-For$", module.caddy.caddyfile)) == 1
    error_message = "One trust list, strict, reading X-Forwarded-For alone."
  }
}

run "rootless_podman_trusts_the_edge_address_alone" {
  command = plan

  variables {
    container_runtime = "podman"
  }

  assert {
    condition     = length(regexall("(?m)^\\s*trusted_proxies static 172\\.31\\.249\\.10/32$", module.caddy.caddyfile)) == 1
    error_message = "Without edge_forwarders a rootless Podman instance trusts exactly Caddy's own address."
  }
}

run "an_empty_settings_file_is_the_derived_peer" {
  command = plan

  variables {
    edge_forwarders = null
  }

  assert {
    condition     = length(regexall("(?m)^\\s*trusted_proxies static 172\\.31\\.249\\.1/32$", module.caddy.caddyfile)) == 1
    error_message = "A null edge_forwarders (a settings file from before the variable) renders the derived peer."
  }
}

run "an_override_replaces_the_derived_peer" {
  command = plan

  variables {
    container_runtime = "podman"
    edge_forwarders   = ["172.31.249.1/32"]
  }

  assert {
    condition     = length(regexall("(?m)^\\s*trusted_proxies static 172\\.31\\.249\\.1/32$", module.caddy.caddyfile)) == 1
    error_message = "edge_forwarders is the whole list: the derived peer is not added to it."
  }
}

run "two_peers_are_two_single_hosts" {
  command = plan

  variables {
    edge_forwarders = ["172.31.249.1/32", "172.31.249.40/32"]
  }

  assert {
    condition     = length(regexall("(?m)^\\s*trusted_proxies static 172\\.31\\.249\\.1/32 172\\.31\\.249\\.40/32$", module.caddy.caddyfile)) == 1
    error_message = "The port forwarder and one connector render as two /32 entries."
  }
}

run "no_range_reaches_the_caddyfile" {
  command = plan

  variables {
    edge_forwarders = ["172.31.249.1/32", "172.31.249.40/32"]
  }

  assert {
    condition     = !strcontains(module.caddy.caddyfile, "172.31.249.0/24") && !strcontains(module.caddy.caddyfile, "private_ranges")
    error_message = "No range and no private_ranges shortcut reaches the Caddyfile."
  }
}

# --- What is refused ---------------------------------------------------------

run "refuses_an_empty_list" {
  command = plan
  variables { edge_forwarders = [] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_text_that_is_not_an_address" {
  command = plan
  variables { edge_forwarders = ["not-an-address"] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_a_host_name" {
  command = plan
  variables { edge_forwarders = ["cloudflared/32"] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_an_empty_string" {
  command = plan
  variables { edge_forwarders = [""] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_whitespace" {
  command = plan
  variables { edge_forwarders = [" "] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_an_address_with_whitespace_around_it" {
  command = plan
  variables { edge_forwarders = [" 172.31.249.1/32"] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_two_addresses_in_one_entry" {
  command = plan
  variables { edge_forwarders = ["172.31.249.1/32 172.31.249.0/24"] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_a_null_entry" {
  command = plan
  variables { edge_forwarders = [null] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_a_bare_address" {
  command = plan
  variables { edge_forwarders = ["172.31.249.1"] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_an_octet_out_of_range" {
  command = plan
  variables { edge_forwarders = ["172.31.249.256/32"] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_the_instance_network" {
  command = plan
  variables { edge_forwarders = ["172.31.249.0/24"] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_a_small_range" {
  command = plan
  variables { edge_forwarders = ["172.31.249.0/31"] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_everything" {
  command = plan
  variables { edge_forwarders = ["0.0.0.0/0"] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_a_private_network" {
  command = plan
  variables { edge_forwarders = ["10.0.0.0/8"] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_a_range_written_as_a_host" {
  command = plan
  variables { edge_forwarders = ["172.31.249.1/32/24"] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_a_host_outside_the_subnet" {
  command = plan
  variables { edge_forwarders = ["172.31.250.1/32"] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_a_loopback_or_public_host" {
  command = plan
  variables { edge_forwarders = ["127.0.0.1/32", "203.0.113.9/32"] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_the_network_and_broadcast_addresses" {
  command = plan
  variables { edge_forwarders = ["172.31.249.0/32", "172.31.249.255/32"] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_a_duplicate" {
  command = plan
  variables { edge_forwarders = ["172.31.249.1/32", "172.31.249.1/32"] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_more_than_two_peers" {
  command = plan
  variables { edge_forwarders = ["172.31.249.1/32", "172.31.249.40/32", "172.31.249.41/32"] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_an_ipv6_host" {
  command = plan
  variables { edge_forwarders = ["fd00::1/128"] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_an_ipv4_mapped_ipv6_host" {
  command = plan
  variables { edge_forwarders = ["::ffff:172.31.249.1/128"] }
  expect_failures = [var.edge_forwarders]
}

run "refuses_one_bad_entry_beside_a_good_one" {
  command = plan
  variables { edge_forwarders = ["172.31.249.1/32", "172.31.0.0/16"] }
  expect_failures = [var.edge_forwarders]
}

run "octets_with_leading_zeros_are_refused" {
  command = plan
  variables {
    edge_forwarders = ["172.031.249.004/32"]
  }
  expect_failures = [var.edge_forwarders]
}

run "one_host_written_two_ways_is_refused" {
  command = plan
  variables {
    edge_forwarders = ["172.31.249.4/32", "172.31.249.04/32"]
  }
  expect_failures = [var.edge_forwarders]
}
