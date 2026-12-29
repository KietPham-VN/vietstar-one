output "container_name" {
  value = docker_container.this.name
}

output "url" {
  value = var.host_port == null ? null : "http://${var.host_ip}:${var.host_port}"
}

output "health_url" {
  value = var.host_port == null ? null : "http://${var.host_ip}:${var.host_port}/healthz"
}

# The Caddyfile as uploaded, for the tests of the environments that render it.
output "caddyfile" {
  value = local.caddyfile
}

# The address connections through a published loopback port arrive from, as
# Caddy sees them: the only peer an edge may trust to name the client
# (vietstar-docs:demo-runbook, "Proxy trust and client addresses").
#   Docker Engine, Docker Desktop: the network's gateway (the port forwarder).
#   Rootless Podman (rootlessport): this container's own address, which a
#   local connection is rewritten to. No other container can hold it.
# Null without the address the engine needs: an environment that renders it
# into a Caddyfile then fails its plan instead of trusting another peer.
output "published_port_peer" {
  value = var.container_runtime == "podman" ? var.ipv4_address : var.network_gateway
}
