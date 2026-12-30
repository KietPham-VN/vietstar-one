# What the monitoring containers get on each engine (ADR 0017): on Docker what they always had, on rootless Podman the
# attributes its API reads back, the user's own socket and a fixed address for the collector. Plans with a mocked
# provider; nothing is created. Run: terraform -chdir=infra/terraform/environments/monitoring test

mock_provider "docker" {
  mock_data "docker_network" {
    defaults = {
      ipam_config = [{ subnet = "172.31.249.0/24", gateway = "172.31.249.1", ip_range = "", aux_address = {} }]
    }
  }
}

variables {
  docker_host  = "unix:///nonexistent/engine.sock"
  name_prefix  = "vietstar-one-monitoring-tftest"
  watched      = "vietstar-one-demo-tftest"
  grafana_port = 3999
  directories = {
    alloy                = "/nonexistent/alloy"
    metrics              = "/nonexistent/metrics"
    prometheus           = "/nonexistent/prometheus"
    alertmanager         = "/nonexistent/alertmanager"
    alertmanager_secrets = "/nonexistent/alertmanager-secrets"
    loki                 = "/nonexistent/loki"
    tempo                = "/nonexistent/tempo"
    grafana_datasources  = "/nonexistent/datasources"
    grafana_dashboards   = "/nonexistent/dashboards"
    grafana_secrets      = "/nonexistent/grafana-secrets"
  }
}

run "docker_keeps_its_containers" {
  command = plan

  assert {
    condition = alltrue([for container in docker_container.this :
      container.log_driver == "local" && container.security_opts == toset(["no-new-privileges:true"]) && one(container.capabilities).drop == toset(["ALL"]) && container.userns_mode == null
    ])
    error_message = "Docker's log driver, security options, capabilities or user namespace changed."
  }
  assert {
    condition     = docker_network.this.ipam_options == null
    error_message = "Docker chooses the driver of the network's addresses."
  }
  assert {
    condition     = { for mount in docker_container.this["socket-proxy"].mounts : mount.target => mount.source } == { "/var/run/docker.sock" = "/var/run/docker.sock" }
    error_message = "The socket proxy mounts the Docker socket, and nothing else."
  }
  assert {
    condition     = toset([for mount in docker_container.this["alloy"].mounts : mount.target]) == toset(["/etc/monitoring", "/host/metrics", "/sys/fs/cgroup"]) && alltrue([for mount in docker_container.this["alloy"].mounts : mount.read_only])
    error_message = "The collector mounts its configuration, the metric files and the control groups, read-only."
  }
  assert {
    condition     = alltrue([for network in docker_container.this["alloy"].networks_advanced : network.ipv4_address == null])
    error_message = "On Docker the collector has no fixed address."
  }
  assert {
    condition     = contains(docker_container.this["alloy"].env, "UNMEASURED=none")
    error_message = "Every container metric is kept where the engine measures all of them."
  }
}

run "podman_gets_what_its_api_reads_back" {
  command = plan

  variables {
    container_runtime       = "podman"
    podman_socket_directory = "/run/user/1000/podman"
    capabilities_to_drop    = ["CHOWN", "KILL"]
    memory_measured         = false
  }

  assert {
    condition = alltrue([for container in docker_container.this :
      container.log_driver == "journald" && length(container.mounts) == 0 && one(container.capabilities).drop == toset(["CHOWN", "KILL"])
    ])
    error_message = "Podman takes the journal, plain bind mounts and its own list of capabilities."
  }
  assert {
    condition     = docker_network.this.ipam_options == tomap({ driver = "host-local" })
    error_message = "The network names the address driver Podman reports, or the next plan replaces it."
  }
  assert {
    condition     = { for volume in docker_container.this["socket-proxy"].volumes : volume.container_path => volume.host_path } == { "/var/run/docker.sock" = "/run/user/1000/podman" } && alltrue([for volume in docker_container.this["socket-proxy"].volumes : volume.read_only])
    error_message = "The socket proxy mounts the directory of the user's socket, read-only, where its image declares a volume, and nothing else."
  }
  assert {
    condition     = [for name, container in docker_container.this : name if container.userns_mode != null] == ["socket-proxy"] && docker_container.this["socket-proxy"].user == "65534:65534"
    error_message = "Only the socket proxy runs as the user who owns the socket, and not as root."
  }
  assert {
    condition     = [for network in docker_container.this["alloy"].networks_advanced : network.ipv4_address if network.ipv4_address != null] == ["172.31.249.30"]
    error_message = "The collector takes one address of the watched network that no watched container asks for."
  }
  assert {
    condition     = contains(docker_container.this["alloy"].env, "UNMEASURED=container_memory_rss")
    error_message = "Without a memory controller the collector drops the zeros."
  }
}

run "grafana_alone_is_published_on_loopback" {
  command = plan

  assert {
    condition     = { for name, container in docker_container.this : name => [for port in container.ports : "${port.ip}:${port.external}"] if length(container.ports) > 0 } == { grafana = ["127.0.0.1:3999"] }
    error_message = "Only Grafana has a port, and only on loopback."
  }
}

run "a_podman_stack_needs_its_socket" {
  command = plan

  variables {
    container_runtime = "podman"
  }

  expect_failures = [var.podman_socket_directory]
}
