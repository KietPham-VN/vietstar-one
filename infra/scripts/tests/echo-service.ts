// Upstream stand-in for the candidate routing test: answers every request on
// $PORT with its service name, path and the headers it received. With ?pad=<bytes>&type=<content type> it
// answers that many bytes of that type instead, labelled with &encoding=<coding> when given, for the compression cases.
// With ?redirect=<address> it redirects there.
const service = process.env.SERVICE ?? 'unknown'
const port = Number(process.env.PORT ?? 8000)
Bun.serve({
  port,
  hostname: '0.0.0.0',
  fetch: (request) => {
    const url = new URL(request.url)
    const redirect = url.searchParams.get('redirect')
    if (redirect) return new Response(null, { status: 302, headers: { Location: redirect } })
    const pad = Number(url.searchParams.get('pad') ?? 0)
    if (pad > 0) {
      const headers: Record<string, string> = { 'Content-Type': url.searchParams.get('type') ?? 'text/html' }
      const encoding = url.searchParams.get('encoding')
      if (encoding) headers['Content-Encoding'] = encoding
      return new Response('vietstar '.repeat(Math.ceil(pad / 9)).slice(0, pad), { headers })
    }
    return Response.json({ service, path: url.pathname, headers: Object.fromEntries(request.headers) })
  },
})
console.log(`${service} ready`)
