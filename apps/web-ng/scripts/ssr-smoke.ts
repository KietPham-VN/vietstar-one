// Server-rendering smoke test: builds nothing, starts the built server
// (dist/web-ng/server/server.mjs) against a stub public-catalog backend and
// checks status codes, the SEO head and the rendered body of the public
// pages, the client-only staff pages and the 503 on a catalog failure.
//
//   bun run build && bun run smoke:ssr
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import type { StubBackend } from './ssr-stub-backend.ts'

const root = join(import.meta.dirname, '..')
const outDir = join(root, 'out-tsc', 'smoke')
mkdirSync(outDir, { recursive: true })
const stubFile = join(outDir, 'ssr-stub-backend.mjs')
await build({
  entryPoints: [join(import.meta.dirname, 'ssr-stub-backend.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: stubFile,
  logLevel: 'error',
})
const { startStubBackend } = (await import(pathToFileURL(stubFile).href)) as { startStubBackend: () => Promise<StubBackend> }

const PUBLIC_URL = 'https://vietstar.example'
const failures: string[] = []
let passed = 0

function check(name: string, condition: boolean, detail = ''): void {
  if (condition) passed++
  else failures.push(`${name}${detail ? `: ${detail}` : ''}`)
}

async function waitForServer(url: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited with ${child.exitCode}`)
    try {
      await fetch(url, { signal: AbortSignal.timeout(1_000) })
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }
  throw new Error('server did not start')
}

const backend = await startStubBackend()
const port = 4300 + Math.floor(Math.random() * 500)
const server = spawn(process.execPath, [join(root, 'dist', 'web-ng', 'server', 'server.mjs')], {
  env: { ...process.env, PORT: String(port), VIETSTAR_API_INTERNAL_URL: backend.url, VIETSTAR_PUBLIC_URL: PUBLIC_URL },
  stdio: ['ignore', 'inherit', 'inherit'],
})
const base = `http://127.0.0.1:${port}`

async function page(path: string) {
  const response = await fetch(`${base}${path}`, {
    headers: { cookie: '__Host-vietstar_session=visitor-secret', accept: 'text/html' },
    redirect: 'manual',
  })
  const html = await response.text()
  const head = html.slice(0, html.indexOf('</head>'))
  const body = html.slice(html.indexOf('<body'))
  const meta = (attribute: string, key: string) => new RegExp(`<meta ${attribute}="${key}" content="([^"]*)"`).exec(head)?.[1]
  const jsonLd = [...head.matchAll(/<script type="application\/ld\+json"[^>]*>([^<]*)<\/script>/g)].map(
    (m) => JSON.parse(m[1] ?? 'null') as Record<string, unknown>,
  )
  return {
    status: response.status,
    headers: response.headers,
    title: /<title>([^<]*)<\/title>/.exec(head)?.[1],
    canonical: /<link rel="canonical" href="([^"]*)"/.exec(head)?.[1],
    meta,
    jsonLd,
    body,
  }
}

try {
  await waitForServer(base, server)

  const home = await page('/')
  check('/ status', home.status === 200, String(home.status))
  check('/ title', home.title === 'Vietstar Test – Thiết bị pha chế cà phê', home.title)
  check('/ canonical', home.canonical === `${PUBLIC_URL}/`, home.canonical)
  check('/ og:image', home.meta('property', 'og:image') === `${PUBLIC_URL}/media/catalog/0190a000-0000-7000-8000-000000000001/display`)
  check('/ og:site_name', home.meta('property', 'og:site_name') === 'Vietstar Test')
  check(
    '/ Organization JSON-LD',
    home.jsonLd.some((data) => data['@type'] === 'Organization' && data.address === '12 Nguyễn Huệ, Quận 1, TP.HCM'),
  )
  check('/ body', home.body.includes('Thiết bị pha chế cà phê cho quán và doanh nghiệp') && home.body.includes('Máy xay Mahlkönig EK43'))
  check('/ hydration state', home.body.includes('id="ng-state"'))

  const products = await page('/products')
  check('/products status', products.status === 200)
  check('/products title', products.title === 'Danh mục sản phẩm | Vietstar Test', products.title)
  check('/products canonical', products.canonical === `${PUBLIC_URL}/products`, products.canonical)
  check('/products body', products.body.includes('Máy xay Mahlkönig EK43') && products.body.includes('1 sản phẩm'))

  const category = await page('/products?category=grinder')
  check('/products?category title', category.title === 'Máy xay cà phê | Vietstar Test', category.title)
  check('/products?category canonical', category.canonical === `${PUBLIC_URL}/products?category=grinder`, category.canonical)

  const search = await page('/products?q=xyz')
  check('/products?q noindex', search.meta('name', 'robots') === 'noindex, follow' && search.canonical === undefined)
  check('/products?q empty state', search.body.includes('Không có sản phẩm phù hợp'))

  const product = await page('/products/may-xay-mahlkonig-ek43')
  check('/products/:slug status', product.status === 200)
  check('/products/:slug title', product.title === 'Máy xay Mahlkönig EK43 | Vietstar Test', product.title)
  const description = product.meta('name', 'description') ?? ''
  check(
    '/products/:slug description',
    description.startsWith('Máy xay cà phê thương mại') && description.includes('Giá: 45.000.000 ₫.'),
    description,
  )
  const ld = product.jsonLd.find((data) => data['@type'] === 'Product')
  const offers = ld?.offers as Record<string, unknown> | undefined
  check(
    '/products/:slug Product JSON-LD',
    offers?.priceCurrency === 'VND' && offers.price === 45000000 && offers.itemCondition === 'https://schema.org/RefurbishedCondition',
  )
  check(
    '/products/:slug BreadcrumbList',
    product.jsonLd.some((data) => data['@type'] === 'BreadcrumbList'),
  )
  check(
    '/products/:slug og:image:alt',
    product.meta('property', 'og:image:alt') === 'Mặt trước &quot;EK43&quot;',
    product.meta('property', 'og:image:alt'),
  )
  check('/products/:slug body', product.body.includes('<h1') && product.body.includes('Thông số kỹ thuật'))

  const missing = await page('/products/khong-ton-tai')
  check('/products/<unknown> status 404', missing.status === 404, String(missing.status))
  check('/products/<unknown> title', missing.title === 'Không tìm thấy sản phẩm | Vietstar Test', missing.title)
  check('/products/<unknown> noindex', missing.meta('name', 'robots') === 'noindex, follow')
  check('/products/<unknown> body', missing.body.includes('Không tìm thấy sản phẩm'))

  const contactPage = await page('/contact')
  check('/contact status', contactPage.status === 200)
  check('/contact title', contactPage.title === 'Liên hệ | Vietstar Test', contactPage.title)
  check('/contact body', contactPage.body.includes('sales@example.test'))

  const dashboard = await page('/dashboard')
  check('/dashboard client-rendered', dashboard.status === 200 && !dashboard.body.includes('Tổng quan'))
  check('/dashboard X-Robots-Tag', dashboard.headers.get('x-robots-tag') === 'noindex, nofollow')
  const unknown = await page('/khong-co-trang-nay')
  check('unknown path 404', unknown.status === 404, String(unknown.status))

  check('no visitor cookie reaches the API', backend.headers.length > 0 && backend.headers.every((h) => h.cookie === undefined))

  backend.fail(true)
  const down = await page('/products')
  check('/products 503 on catalog failure', down.status === 503, String(down.status))
  check('/products error body', down.body.includes('Không thể tải dữ liệu'))
} finally {
  server.kill()
  await backend.close()
}

console.log(`SSR smoke: ${passed} passed, ${failures.length} failed`)
for (const failure of failures) console.error(`  FAIL ${failure}`)
process.exit(failures.length === 0 ? 0 : 1)
