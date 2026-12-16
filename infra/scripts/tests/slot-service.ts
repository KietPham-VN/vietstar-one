// Upstream stand-in for the blue-green edge test: serves every PORT=NAME pair
// of $SERVICES (e.g. "8001=server-blue,8002=server-green") and answers with
// the service name and path; /api/slow answers after $SLOW_MS milliseconds.
const slow = Number(process.env.SLOW_MS ?? 3000)
for (const pair of (process.env.SERVICES ?? '').split(',').filter(Boolean)) {
  const [port, service] = pair.split('=')
  Bun.serve({
    port: Number(port),
    hostname: '0.0.0.0',
    idleTimeout: 30,
    fetch: async (request) => {
      const path = new URL(request.url).pathname
      if (path === '/api/slow') await Bun.sleep(slow)
      return Response.json({ service, path })
    },
  })
}
console.log('slots ready')
