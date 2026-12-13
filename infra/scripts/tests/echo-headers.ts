// Upstream stand-in for the proxy-chain test: answers every request with the
// headers it received, on the server's HTTP and gRPC ports.
const reply = (request: Request) => Response.json(Object.fromEntries(request.headers))
for (const port of [8000, 50051]) Bun.serve({ port, hostname: '0.0.0.0', fetch: reply })
console.log('echo ready')
