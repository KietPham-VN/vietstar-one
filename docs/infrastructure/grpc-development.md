# gRPC development

The versioned `vietstar.system.v1.SystemService/Ping` unary call returns
`pong` and the server version. The contract lives in
`contracts/proto/vietstar/system/v1/system.proto`. Cargo generates the Tonic and
Prost bindings in its build output using the mise-pinned `protoc`. Buf
generates the committed Protobuf-ES bindings consumed through
`@vietstar/api-client/system`.

```powershell
mise install
bun install --frozen-lockfile
task proto:generate
task dev:server
```

In another terminal, run `task dev:web` and open `http://localhost:5173`.
The React connection check uses Connect-ES gRPC-Web and Connect-Query. The
browser uses its own origin. During local development Vite forwards system RPC
requests to Tonic and `/api` to Axum.

| Listener | Default | Purpose |
| --- | --- | --- |
| Tonic | `127.0.0.1:50051` | Native HTTP/2 gRPC and HTTP/1.1 gRPC-Web |
| Axum | `127.0.0.1:8000` | `GET /api/healthz` process liveness |
| Vite | `localhost:5173` | Browser same-origin development proxy |

Set `VIETSTAR_GRPC_ADDR` or `VIETSTAR_HTTP_ADDR` on the server to change its
bind addresses. Set `VIETSTAR_GRPC_PROXY_TARGET` or
`VIETSTAR_HTTP_PROXY_TARGET` in the Vite process environment when using
alternate local ports. Use loopback addresses for direct development. The
liveness and ping checks do not require storage.

The optional Docker-hosted Caddy routes also support the same-origin browser
flow. See the [local infrastructure guide](local-development.md#caddy-and-native-processes)
for host reachability and firewall guidance. If enabled, run
`task rpc:smoke -- http://127.0.0.1:8080` to check the Caddy route.

```powershell
cargo test --locked -p vietstar-transport-grpc --test system
task test:web
task rpc:smoke
```

The first command exercises a native Tonic client over a real socket. The
frontend test checks the generated method and query integration. The smoke
command calls Axum and sends a gRPC-Web request through the running frontend
proxy. Browser sessions, authorization, domain RPCs, and production TLS are
outside this foundation.
