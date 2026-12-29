# Which peer an edge may trust to name the client: where the engine delivers
# connections to the published loopback port. Measured on real engines by
# infra/scripts/tests/client-ip.tests.ps1 (task test:proxy:client-ip).
# Plans with a mocked Docker provider; nothing is created.
# Run: terraform -chdir=infra/terraform/modules/caddy test

mock_provider "docker" {}

variables {
  name_prefix     = "vietstar-one-test"
  network_name    = "vietstar-one-test-network"
  labels          = {}
  host_ip         = "127.0.0.1"
  host_port       = 18090
  ipv4_address    = "172.30.0.10"
  network_gateway = "172.30.0.1"
}

run "docker_delivers_published_connections_from_the_gateway" {
  command = plan

  assert {
    condition     = output.published_port_peer == "172.30.0.1"
    error_message = "On Docker the published port's connections come from the network gateway."
  }
}

run "rootless_podman_delivers_them_from_the_edge_itself" {
  command = plan

  variables {
    container_runtime = "podman"
  }

  assert {
    condition     = output.published_port_peer == "172.30.0.10"
    error_message = "On rootless Podman the published port's connections come from Caddy's own address, never the gateway."
  }
}

run "without_the_address_no_other_peer_stands_in" {
  command = plan

  variables {
    network_gateway = null
  }

  assert {
    condition     = output.published_port_peer == null
    error_message = "An unknown forwarder address must not fall back to another peer."
  }
}

run "rootless_podman_without_its_own_address_has_no_peer" {
  command = plan

  variables {
    container_runtime = "podman"
    ipv4_address      = null
  }

  assert {
    condition     = output.published_port_peer == null
    error_message = "On Podman a missing fixed address must not fall back to the gateway."
  }
}

run "docker_without_a_gateway_does_not_trust_the_edge_itself" {
  command = plan

  variables {
    network_gateway = null
  }

  assert {
    condition     = output.published_port_peer != "172.30.0.10"
    error_message = "On Docker Caddy's own address is never the peer of the published port."
  }
}

run "the_peer_is_one_address_never_a_range" {
  command = plan

  assert {
    condition     = can(cidrhost("${output.published_port_peer}/32", 0)) && !strcontains(output.published_port_peer, "/")
    error_message = "The peer is a bare IPv4 address; the environment adds /32."
  }
}
