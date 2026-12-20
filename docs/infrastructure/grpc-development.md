# gRPC development

The versioned `vietstar.system.v1.SystemService/Ping` unary call returns
`pong` and the server version. The contract lives in
`contracts/proto/vietstar/system/v1/system.proto`. `Grpc.Tools` generates the C#
service bases and messages at build time in `src/Vietstar.Contracts` (nothing is
committed). Buf generates the committed Protobuf-ES bindings consumed through
`@vietstar/api-client/system`; `task verify:contracts` fails when they are stale.

```powershell
mise install
bun install --frozen-lockfile --ignore-scripts
task proto:generate
task dev:server
```

In another terminal, run `task dev:web` and open `http://localhost:4200`.
The Angular application calls the server with Connect-ES over gRPC-Web from
its own origin: during development `ng serve` forwards every
`/vietstar.*` service path, `/api`, `/media` and the crawler files to the
server's HTTP listener (`apps/web/proxy.conf.mjs`).

| Listener | Default | Purpose |
| --- | --- | --- |
| Kestrel gRPC | `127.0.0.1:50051` | Native gRPC, HTTP/2 only (cleartext Kestrel cannot share it with HTTP/1.1) |
| Kestrel HTTP | `127.0.0.1:8000` | gRPC-Web, `/api` (`GET /api/healthz` liveness), `/media`, robots and sitemaps over HTTP/1.1 |
| `ng serve` | `localhost:4200` | Browser same-origin development proxy |

Set `VIETSTAR_GRPC_ADDR` or `VIETSTAR_HTTP_ADDR` on the server to change its
bind addresses, and `VIETSTAR_HTTP_PROXY_TARGET` in the `ng serve` environment
when the server's HTTP listener uses another port. Use loopback addresses for
direct development. The liveness and ping checks do not require storage.

## Interactive native gRPC testing

`mise install` installs grpcurl `1.9.4` and gRPCui `1.5.4` from upstream
release binaries, including Windows AMD64. Run `task dev:server`, then use
these commands from a second terminal.

```powershell
task grpc:list
task grpc:describe
task grpc:describe SYMBOL=vietstar.system.v1.PingResponse
task grpc:health
task grpc:ping
task grpc:ui
```

Open `http://127.0.0.1:18080`. Select `vietstar.system.v1.SystemService`,
choose `Ping`, and click **Invoke** with the empty request. The response
contains `pong` and the server version. The dashboard discovers services and
request schemas through native reflection. The terminal health check calls
`grpc.health.v1.Health/Check` and returns `SERVING` when the process can serve
RPCs. It does not test storage connectivity.

```powershell
$env:VIETSTAR_GRPC_TARGET = '127.0.0.1:50051'
$env:VIETSTAR_GRPC_UI_PORT = '18081'
task grpc:ui
```

`VIETSTAR_GRPC_TARGET` applies to all `grpc:*` tasks. The dashboard listener
stays on IPv4 loopback. Use the supplied plaintext commands with local
development servers. Stop gRPCui with Ctrl+C when finished. Keep the dashboard
off public interfaces. Native gRPC accepts anonymous calls only (it refuses
any `Authorization` header or session cookie); call authenticated RPCs
through gRPC-Web with a browser session, as the web client does.

Direct server startup leaves reflection disabled. `task dev:server` enables
it through `VIETSTAR_GRPC_REFLECTION=1`; reflection requires a loopback gRPC
listener and is refused when `VIETSTAR_ENVIRONMENT=production`. Set `VIETSTAR_GRPC_REFLECTION=0` when testing a configuration
that binds a non-loopback address. Standard gRPC health remains available when
reflection is disabled.

grpcurl and gRPCui call native HTTP/2 gRPC. gRPCui happens to render a browser
interface, with its local process making the native calls server-side. The
browser gRPC-Web path is covered by the web unit tests and the end-to-end suite
and does not rely on reflection.

## Request IDs, the call log and metrics

Every gRPC request gets a server-generated request ID before anything can
refuse it (`RpcTelemetryMiddleware`, the outermost transport middleware). The
same UUID is:

- the `x-request-id` response header, on successes, errors and refusals alike
  (a request ID the caller sends is never read);
- the `RequestId` of the request's operation context, so the `request_id` of
  its audit rows;
- a log scope, so every line the request writes carries it.

The server writes one line per call when it ends:

```text
rpc vietstar.catalog.v1.ProductService/GetProduct OK in 4.2 ms, request 43 B, response 912 B, aborted False, id 019b3a52-…
```

The method is the matched gRPC method (`unknown` for a path that matches
none, so a caller cannot put text into the log), the status is the gRPC
status (`NONE` for an HTTP 415), `aborted` says the caller left before the
reply, and the sizes are the declared request body and the response message.
No message, header, cookie or identity is logged. Health and reflection calls
log at `Debug`. A deadline that ran out is logged as `DeadlineExceeded`
although the reply stays `Cancelled`.

The same facts are System.Diagnostics.Metrics instruments on the meter
`Vietstar.Transport.Grpc`: `vietstar.rpc.server.duration` (seconds, tagged
with `rpc.method`, `rpc.grpc.status_code` and `vietstar.rpc.aborted`),
`vietstar.rpc.server.request.size` and `vietstar.rpc.server.response.size`
(bytes, tagged with `rpc.method`). They cost nothing until something listens.
Nothing exports them: read them from a process you can attach to with
`dotnet-counters monitor --counters Vietstar.Transport.Grpc`, next to
ASP.NET Core's own `Microsoft.AspNetCore.Hosting` meter
(`http.server.request.duration`, whose `http.route` is the gRPC method). In
DEMO the log line is the record: latency percentiles and error rates are
computed from it. No `ActivitySource` was added: ASP.NET Core already starts
an activity per request when something listens, Grpc.AspNetCore tags it with
the method and status, and the middleware adds `vietstar.request_id`.

### The browser's call log (development only)

`ng serve` logs every call of the browser application to the console
(`apps/web/src/app/core/api/rpc-debug.ts`):

```text
[rpc] vietstar.catalog.v1.ProductService/GetProduct ok 12.3 ms id=019b3a52-…
[rpc] vietstar.identity.v1.AuthService/Logout Unauthenticated 8.1 ms id=019b3a53-… error=unauthenticated
```

The `id` is the server's request ID: search the server log or
`audit_records.request_id` for it. Choose the mode in the browser console; it
applies from the next call:

```js
localStorage.setItem('vietstar:rpc-debug', 'payload') // or 'metadata' (the default), 'off'
```

| Mode | Logs |
| --- | --- |
| `off` | Nothing |
| `metadata` | Method, gRPC status, duration, request ID, the server's error category |
| `payload` | The above plus the request and response, built from the schema |

In `payload` mode only the public, unauthenticated reads listed in
`PAYLOAD_VALUE_ALLOWLIST` show field values. Every other method shows the
shape of its messages only (`<string 12>`, `<number>`, `<3 items>`), so staff
data, personal data and business figures never reach the console. In every
method `bytes` fields are replaced with their length before anything is
serialized, and fields named like a credential, token, cursor or contact
detail are `<redacted>` at any depth. Headers are never logged.

The module is imported behind Angular's `ngDevMode`, so a production build
does not contain it; `check:bundle` fails the build if it does.

### What gRPC-Web cannot do in a browser

- Every call is a `POST`: the browser's HTTP cache, a CDN, `ETag`/`304` and
  a service worker's data cache never apply to an RPC. Public pages are cached
  by the renderer (`apps/web/src/page-cache.ts`), media by its `ETag`.
- No client streaming and no bidirectional streaming; the contracts are unary.
- `fetch` reports no upload progress.
- Bodies are binary Protobuf, unreadable in the network panel: use the call
  log above, or `grpcurl` for the public services.
- gRPC's own response compression is off (`ResponseCompressionLevel`); whether
  a proxy compresses the responses has not been measured on the wire yet.

## Proxy and verification

The optional Caddy routes of the local stack predate the .NET server; see the
[local infrastructure guide](local-development.md#caddy-and-native-processes).
The [candidate stack](../deployment/candidate.md) serves the production shape:
Caddy routes gRPC-Web and the API to the server's HTTP listener and everything
else to the Angular SSR server.

```powershell
task test
task test:web
task test:e2e
```

`task test` runs the host tests, which exercise the gRPC transport (content
types, browser headers, admission limits, error mapping, request IDs and the
call telemetry) without a database.
The frontend tests check the generated clients and the transport
(`apps/web/src/app/core/api/transport.ts`). `task test:e2e` drives the running
candidate through the browser, gRPC-Web included.
