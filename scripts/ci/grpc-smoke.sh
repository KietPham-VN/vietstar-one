#!/usr/bin/env bash
# CI step, rust job: starts the server (with reflection) and the Vite proxy, then checks
# HTTP health, gRPC-Web through the proxy, native gRPC (list, describe,
# health, ping) and gRPC UI. Needs the workspace binaries built in the job.
# Run by .github/workflows/ci.yml; not meant for a developer machine.
set -eo pipefail

bun install --frozen-lockfile
cargo build --locked --workspace --all-features --bins
VIETSTAR_GRPC_REFLECTION=1 target/debug/vietstar-server &
server_pid=$!
(
  cd apps/web
  exec bun --bun ./node_modules/.bin/vp dev --host 127.0.0.1 --strictPort
) &
vite_pid=$!
trap 'kill "$server_pid" "$vite_pid" 2>/dev/null || true' EXIT
curl --fail --silent --show-error --retry 15 --retry-all-errors --max-time 3 http://127.0.0.1:5173/api/healthz
bun run --filter @vietstar/web smoke:rpc http://127.0.0.1:5173
task grpc:list | grep -Fx 'vietstar.system.v1.SystemService'
task grpc:describe SYMBOL=vietstar.system.v1.PingResponse | grep -F 'string version = 2;'
task grpc:health | grep -F '"status": "SERVING"'
task grpc:ping | grep -F '"message": "pong"'
grpcui -open-browser=false -bind 127.0.0.1 -port 18080 -plaintext 127.0.0.1:50051 &
ui_pid=$!
trap 'kill "$server_pid" "$vite_pid" "$ui_pid" 2>/dev/null || true' EXIT
curl --fail --silent --show-error --retry 10 --retry-connrefused http://127.0.0.1:18080/ > "${RUNNER_TEMP}/grpcui.html"
grep -Fq 'vietstar.system.v1.SystemService' "${RUNNER_TEMP}/grpcui.html"
