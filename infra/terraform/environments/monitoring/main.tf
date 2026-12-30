# Monitoring, logging and alerting (vietstar-docs:monitoring), a stack
# of its own beside the one it watches. Alloy collects; Prometheus, Loki and
# Tempo store metrics, logs and traces; Alertmanager notifies; Grafana shows.
# Only Alloy joins the watched network (alias `telemetry`), only Grafana is
# published, on loopback, and only the socket proxy sees the engine's socket.
locals {
  images = jsondecode(file("${path.module}/../../../config/images.json"))
  podman = var.container_runtime == "podman"

  labels = {
    "io.vietstar-one.project"     = "vietstar-one"
    "io.vietstar-one.environment" = "monitoring"
    "io.vietstar-one.instance"    = var.name_prefix
    "io.vietstar-one.purpose"     = "monitoring"
  }
  # Docker Desktop group (vietstar-docs:docker-desktop-groups); volumes and networks keep `labels` exactly.
  container_labels = merge(local.labels, {
    "io.vietstar-one.managed-by" = "terraform"
    "com.docker.compose.project" = var.name_prefix
  })

  # A reserved test name (RFC 6761) resolves nowhere: the candidate's address is this machine, with its own CA.
  public_host = var.public_url == null ? null : regex("^https://([^/:]+)", var.public_url)[0]
  test_host   = local.public_host != null && endswith(coalesce(local.public_host, "-"), ".test")

  services = {
    socket-proxy = {
      # On Podman this user is mapped to the one who owns the socket (userns_mode below).
      user = "65534:${local.podman ? 65534 : var.docker_socket_group}", memory = 32, data = null
      # Reading lists, states, statistics, events and logs. Not /containers/<id>/archive, which would read any
      # file of any container, /run/secrets included.
      command = concat(local.podman ? ["-socketpath=/var/run/docker.sock/podman.sock"] : [], [
        "-listenip=0.0.0.0", "-allowfrom=alloy", "-loglevel=WARN",
        "-allowHEAD=/_ping",
        # The proxy anchors the whole expression, so the alternatives need their own group.
        "-allowGET=(/_ping|(/v1\\.[0-9]+)?/(version|info|events|networks|containers/json|containers/[a-zA-Z0-9_.-]+/(json|logs|stats)))",
      ])
      env    = []
      mounts = {}
    }
    alloy = {
      user = "473:473", memory = 384, data = "/var/lib/alloy/data"
      command = [
        "run", "/etc/monitoring", "--storage.path=/var/lib/alloy/data", "--disable-reporting",
        "--server.http.listen-addr=127.0.0.1:12345",
        # prometheus.enrich, which names the containers' metrics.
        "--stability.level=public-preview",
      ]
      env = concat(["WATCHED=${var.watched}", "MONITORING=${var.name_prefix}", "UNMEASURED=${var.memory_measured ? "none" : "container_memory_rss"}"],
      var.public_url == null ? [] : ["PUBLIC_URL=${var.public_url}", "PUBLIC_TLS_INSECURE=${local.test_host}"])
      mounts = { "/etc/monitoring" = var.directories.alloy, "/host/metrics" = var.directories.metrics }
    }
    prometheus = {
      user = "65534:65534", memory = 384, data = "/prometheus"
      command = [
        "--config.file=/etc/monitoring/prometheus.yml", "--storage.tsdb.path=/prometheus",
        "--storage.tsdb.retention.time=30d", "--storage.tsdb.retention.size=4GB",
        "--web.enable-remote-write-receiver", "--log.level=warn",
      ]
      env    = []
      mounts = { "/etc/monitoring" = var.directories.prometheus }
    }
    alertmanager = {
      user = "65534:65534", memory = 96, data = "/alertmanager"
      command = [
        "--config.file=/etc/monitoring/alertmanager.json", "--storage.path=/alertmanager",
        "--cluster.listen-address=", "--log.level=warn",
      ]
      env    = []
      mounts = { "/etc/monitoring" = var.directories.alertmanager, "/run/secrets" = var.directories.alertmanager_secrets }
    }
    loki = {
      user    = "10001:10001", memory = 384, data = "/loki"
      command = ["-config.file=/etc/monitoring/loki.yml"]
      env     = []
      mounts  = { "/etc/monitoring" = var.directories.loki }
    }
    tempo = {
      user    = "10001:10001", memory = 384, data = "/var/tempo"
      command = ["-config.file=/etc/monitoring/tempo.yml"]
      env     = []
      mounts  = { "/etc/monitoring" = var.directories.tempo }
    }
    grafana = {
      user    = "472:0", memory = 640, data = "/var/lib/grafana"
      command = null
      env = [
        "GF_SECURITY_ADMIN_PASSWORD__FILE=/run/secrets/admin_password",
        "GF_SERVER_ROOT_URL=http://localhost:${var.grafana_port}",
        "GF_ANALYTICS_REPORTING_ENABLED=false", "GF_ANALYTICS_CHECK_FOR_UPDATES=false", "GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES=false",
        "GF_SECURITY_DISABLE_GRAVATAR=true", "GF_NEWS_NEWS_FEED_ENABLED=false", "GF_USERS_ALLOW_SIGN_UP=false",
        "GF_PLUGINS_PREINSTALL_DISABLED=true", "GF_LOG_LEVEL=warn",
        "GF_DASHBOARDS_DEFAULT_HOME_DASHBOARD_PATH=/etc/grafana/provisioning/dashboards/overview.json",
      ]
      mounts = {
        "/etc/grafana/provisioning/datasources" = var.directories.grafana_datasources
        "/etc/grafana/provisioning/dashboards"  = var.directories.grafana_dashboards
        "/run/secrets"                          = var.directories.grafana_secrets
      }
    }
  }
}

data "docker_network" "watched" {
  name = "${var.watched}-network"
}

locals {
  # What each container sees of the host, read-only: its own files, the engine's socket for the proxy, and the control
  # groups for cAdvisor in Alloy (processor and memory use of every container).
  binds = { for name, service in local.services : name => merge(service.mounts,
    # One target for the socket's directory on Podman and the socket on Docker: the image declares a volume there, and an
    # engine puts an anonymous one, which no plan knows and no removal deletes, where nothing is mounted.
    name != "socket-proxy" ? {} : { "/var/run/docker.sock" = local.podman ? var.podman_socket_directory : "/var/run/docker.sock" },
    name != "alloy" ? {} : { "/sys/fs/cgroup" = "/sys/fs/cgroup" },
  ) }
  # Rootless Podman hands out addresses in rising order and would give the collector that of a watched container at
  # rest, which then could not start. This one is below the dynamic range of a watched network that has one.
  collector_address = local.podman ? cidrhost(one(data.docker_network.watched.ipam_config).subnet, 30) : null
}

resource "docker_network" "this" {
  name   = "${var.name_prefix}-network"
  driver = "bridge"
  # What Podman reports for a network it chose the addresses of; without it every plan would replace the network.
  ipam_options = local.podman ? { driver = "host-local" } : null

  dynamic "labels" {
    for_each = local.labels
    content {
      label = labels.key
      value = labels.value
    }
  }
}

resource "docker_volume" "data" {
  for_each = { for name, service in local.services : name => service if service.data != null }
  name     = "${var.name_prefix}-${each.key}"

  dynamic "labels" {
    for_each = local.labels
    content {
      label = labels.key
      value = labels.value
    }
  }
}

resource "docker_image" "this" {
  for_each     = local.services
  name         = local.images[each.key]
  keep_locally = true
}

# The provider reports a changed mount as an update in place but leaves the container as it is, so a new
# configuration or credential would not arrive. A change here replaces the container instead.
resource "terraform_data" "mounts" {
  for_each = local.services
  input    = each.value.mounts
}

resource "docker_container" "this" {
  for_each = local.services
  name     = "${var.name_prefix}-${each.key}"
  image    = docker_image.this[each.key].image_id
  command  = each.value.command
  # All are Go programs: told their limit, they collect garbage instead of being killed.
  env  = concat(each.value.env, ["GOMEMLIMIT=${floor(each.value.memory * 0.85)}MiB"])
  user = each.value.user
  # Alloy labels host metrics with it; the default would change with every new container.
  hostname     = each.key
  restart      = "unless-stopped"
  must_run     = false
  memory       = each.value.memory
  memory_swap  = each.value.memory
  stop_timeout = 30
  # With the network itself as network_mode the provider ignores the aliases (as for fixed addresses, modules/caddy).
  network_mode = "bridge"
  read_only    = true
  tmpfs        = { "/tmp" = "rw,noexec,nosuid,nodev,size=64m${local.podman ? ",rprivate,tmpcopyup" : ""}" }

  security_opts = [local.podman ? "no-new-privileges" : "no-new-privileges:true"]
  capabilities { drop = var.capabilities_to_drop }
  # The user's own socket is not group-readable: the proxy's unprivileged user is that user outside the container.
  userns_mode = local.podman && each.key == "socket-proxy" ? "keep-id:uid=65534,gid=65534" : null

  networks_advanced {
    name    = docker_network.this.name
    aliases = [each.key]
  }

  # The applications send to http://telemetry:4318; the probes reach the edge by its container name.
  dynamic "networks_advanced" {
    for_each = each.key == "alloy" ? [data.docker_network.watched.name] : []
    content {
      name         = networks_advanced.value
      aliases      = ["telemetry"]
      ipv4_address = local.collector_address
    }
  }

  dynamic "host" {
    for_each = each.key == "alloy" && local.test_host ? [local.public_host] : []
    content {
      host = host.value
      ip   = "host-gateway"
    }
  }

  dynamic "ports" {
    for_each = each.key == "grafana" ? [var.grafana_port] : []
    content {
      internal = 3000
      external = ports.value
      ip       = "127.0.0.1"
    }
  }

  dynamic "volumes" {
    for_each = each.value.data == null ? [] : [each.value.data]
    content {
      volume_name    = docker_volume.data[each.key].name
      container_path = volumes.value
    }
  }

  dynamic "mounts" {
    for_each = local.podman ? {} : local.binds[each.key]
    content {
      type      = "bind"
      source    = mounts.value
      target    = mounts.key
      read_only = true
    }
  }

  # Podman's compatibility API does not read back structured mounts (ADR 0017).
  dynamic "volumes" {
    for_each = local.podman ? local.binds[each.key] : {}
    content {
      host_path      = volumes.value
      container_path = volumes.key
      read_only      = true
    }
  }

  log_driver = local.podman ? "journald" : "local"
  log_opts   = local.podman ? null : { max-size = "5m", max-file = "2" }

  dynamic "labels" {
    for_each = merge(local.container_labels, {
      "io.vietstar-one.role" = each.key
    })
    content {
      label = labels.key
      value = labels.value
    }
  }

  lifecycle {
    replace_triggered_by = [terraform_data.mounts[each.key]]
    # Podman reports "private" for keep-id, and every plan would replace the proxy. It follows the engine, which a
    # stack never changes.
    ignore_changes = [userns_mode]
  }
}
