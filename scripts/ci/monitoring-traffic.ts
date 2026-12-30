// Visits a candidate stack from inside its network, with synthetic personal data in every place a person can type it
// (monitoring-live.ts, which then looks for it in the logs and traces). Mounted alone into a container: no imports.
//   TARGET=http://<edge>:8080 PUBLIC_URL=https://... MARK=<word> bun monitoring-traffic.ts
const target = process.env.TARGET ?? ''
const site = new URL(process.env.PUBLIC_URL ?? 'https://localhost')
const mark = process.env.MARK ?? 'synthetic'
const typed = { name: `Tên ${mark}name`, email: `${mark}mail@example.test`, phone: '0912 345 678', secret: `${mark}secret` }
const cookies = new Map<string, string>()

async function visit(address: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(address, site)
  const headers = new Headers(init.headers)
  headers.set('Host', site.host)
  headers.set('Origin', site.origin)
  // As in-app browsers and proxies write them, with brackets and quotes.
  headers.set('User-Agent', `Mozilla/5.0 [FBAN/FBIOS;FBAV/1;] ${mark}agent`)
  headers.set('Forwarded', `for="[2001:db8::17]";by=${mark}proxy`)
  headers.set('X-Vietstar-Csrf', `${mark}csrf`)
  headers.set('Sec-Ch-Ua', `"${mark}browser";v="1"`)
  headers.set('Referer', `${site.origin}/?q=${mark}referer`)
  if (cookies.size) headers.set('Cookie', [...cookies].map(([name, value]) => `${name}=${value}`).join('; '))
  const response = await fetch(target + url.pathname + url.search, { ...init, headers, redirect: 'manual' })
  for (const line of response.headers.getSetCookie()) {
    const pair = line.split(';')[0]
    cookies.set(pair.slice(0, pair.indexOf('=')).trim(), pair.slice(pair.indexOf('=') + 1))
  }
  const location = response.headers.get('location')
  return location && response.status < 400 ? visit(new URL(location, url).toString()) : response
}

const text = (field: number, value: string) => {
  const bytes = new TextEncoder().encode(value)
  return [field * 8 + 2, bytes.length, ...bytes]
}

/** One gRPC-Web call; returns the gRPC status and the body's bytes. */
async function rpc(method: string, message: number[]): Promise<{ status: string; body: Uint8Array; request: string }> {
  const response = await visit(`/vietstar.catalog.v1.${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/grpc-web+proto', 'X-Grpc-Web': '1' },
    body: new Uint8Array([0, 0, 0, message.length >> 8, message.length & 255, ...message]),
  })
  const body = new Uint8Array(await response.arrayBuffer())
  const status = response.headers.get('grpc-status') ?? /grpc-status:\s*(\d+)/.exec(new TextDecoder('latin1').decode(body))?.[1] ?? `HTTP ${response.status}`
  return { status, body, request: response.headers.get('x-request-id') ?? '' }
}

const results: Record<string, string | number> = {}

results.search = (await visit(`/products?search=${encodeURIComponent(typed.name)}&email=${typed.email}&code=${typed.secret}`)).status
results.catalog = (await rpc('PublicCatalogService/ListPublishedProducts', [])).status

// The version is the first field of the first message in the answer: after the frame's header, the message's tag and
// its length (a varint), come the version's tag, length and text.
const consent = (await rpc('PublicCatalogService/GetLeadConsent', [])).body
const versionAt = consent.findIndex((byte, index) => index > 5 && byte < 128) + 2
const version = new TextDecoder().decode(consent.slice(versionAt + 1, versionAt + 1 + consent[versionAt]))
const lead = [...text(1, typed.name), ...text(2, typed.phone), ...text(3, `${typed.email} ${typed.secret}`), 32, 1, ...text(5, version), 48, 1]
const submitted = await rpc('PublicCatalogService/SubmitLead', lead)
results.lead = submitted.status
results.leadRequest = submitted.request
results.invalidLead = (await rpc('PublicCatalogService/SubmitLead', [...text(1, typed.name), ...text(2, `${mark}phone`)])).status

const report = {
  name: typed.name,
  code: typed.secret,
  message: typed.email,
  route: `/admin/users/${mark}id?q=${typed.email}`,
  frames: [`${typed.name}.js:1:1`, 'main-ABCDEFGH.js:1:2345'],
}
const reported = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(report) }
results.browserError = (await visit(`/api/client-errors?token=${typed.secret}`, reported)).status

// What a page measured, and the lead above as a call it saw fail: its request ID leads to the server's line and the trace.
const measured = {
  release: typed.name,
  device: 'mobile',
  url: `/products?q=${typed.phone}&token=${typed.secret}`,
  vitals: [
    { name: 'LCP', value: 1830, route: '/products/:slug', element: typed.name },
    { name: 'INP', value: 96, route: '/contact' },
    { name: 'CLS', value: 0.02, route: `/products/${mark}slug` },
  ],
  calls: [{ method: 'vietstar.catalog.v1.PublicCatalogService/SubmitLead', status: 'Internal', requestId: submitted.request, message: typed.email }],
}
results.browserMetrics = (await visit(`/api/client-metrics?token=${typed.secret}`, { ...reported, body: JSON.stringify(measured) })).status

const page = await (await visit('/api/auth/login?returnUrl=%2Fadmin')).text()
const action = /"loginAction"\s*:\s*"([^"]+)"/.exec(page)?.[1] ?? /<form[^>]*action="([^"]+)"/.exec(page)?.[1]
if (!action) throw new Error('no sign-in form')
const form = new URLSearchParams({ username: typed.email, password: typed.secret, credentialId: '' }).toString()
const address = action.replaceAll('&amp;', '&').replaceAll(String.raw`\u0026`, '&').replaceAll(String.raw`\/`, '/')
results.signIn = (await visit(address, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form })).status

// Nothing here leads to the monitoring stack: neither a path of the edge nor the name its own network knows.
const routes = await Promise.all(['/grafana/', '/grafana/login', '/d/vietstar-overview', '/api/ds/query', '/api/datasources', '/login'].map(async (path) => [path, await (await visit(path)).text()]))
results.grafanaRoutes = routes.filter(([, body]) => /grafana/i.test(body)).map(([path]) => path).join(' ')
results.grafanaDirect = await fetch('http://grafana:3000/login', { signal: AbortSignal.timeout(5000) }).then((response) => `HTTP ${response.status}`, () => 'unreachable')

console.log(JSON.stringify(results))
