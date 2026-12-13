// Upstream stand-in for the candidate routing test: answers every request on
// $PORT with its service name, path and the headers it received.
const service = process.env.SERVICE ?? 'unknown'
const port = Number(process.env.PORT ?? 8000)
Bun.serve({
  port,
  hostname: '0.0.0.0',
  fetch: (request) => Response.json({ service, path: new URL(request.url).pathname, headers: Object.fromEntries(request.headers) }),
})
console.log(`${service} ready`)
