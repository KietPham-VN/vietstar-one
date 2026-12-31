// Server-rendering smoke test: builds nothing, starts the built server
// (dist/web/server/server.mjs) against a stub public-catalog backend and
// checks status codes, the SEO head and the rendered body of the public
// pages, the client-only staff pages and the 503 on a catalog failure.
//
//   bun run build && bun run smoke:ssr
import { createHash, randomInt } from 'node:crypto'
import { startPublicStack } from './public-stack.ts'

const PUBLIC_URL = 'https://vietstar.example'
const results: { name: string; passed: boolean; detail: string }[] = []

function check(name: string, passed: boolean, detail = ''): void {
  results.push({ name, passed, detail })
}

const stack = await startPublicStack({ port: randomInt(4300, 4800), publicUrl: PUBLIC_URL })
const { backend, base } = stack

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
    html,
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
  const health = await fetch(`${base}/healthz`)
  const before = backend.headers.length
  check(
    '/healthz answers ok without the backend',
    health.status === 200 && (await health.text()) === 'ok' && backend.headers.length === before,
  )
  check('/healthz is not cached', health.headers.get('cache-control') === 'no-store')

  const home = await page('/')
  check('/ status', home.status === 200, String(home.status))
  check('/ title', home.title === 'Vietstar Test – Thiết bị pha chế cà phê', home.title)
  check('/ canonical', home.canonical === `${PUBLIC_URL}/`, home.canonical)
  check('/ og:image', home.meta('property', 'og:image') === `${PUBLIC_URL}/media/catalog/0190a000-0000-7000-8000-000000000001/display`)
  // /media/* belongs to the API (catalog photos) behind the reverse proxy.
  check('/ build assets stay out of /media/', !/(href|src)="\/?media\/(?!catalog\/)/.test(home.html))
  check('/ og:site_name', home.meta('property', 'og:site_name') === 'Vietstar Test')
  check(
    '/ Organization JSON-LD',
    home.jsonLd.some((data) => data['@type'] === 'Organization' && data.address === '12 Nguyễn Huệ, Quận 1, TP.HCM'),
  )
  check('/ body', home.body.includes('Máy pha cà phê</span> cho quán và doanh nghiệp') && home.body.includes('Máy xay Mahlkönig EK43'))
  check('/ has no telemetry tag by default', !home.html.includes('vietstar-telemetry'))
  check(
    '/ has no analytics by default',
    !home.html.includes('vietstar-analytics') &&
      !home.html.includes('href="/privacy"') &&
      !(home.headers.get('content-security-policy') ?? '').includes('google'),
  )
  check('/privacy does not exist without analytics', (await page('/privacy')).status === 404)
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
  // The opening hours arrive as the server wrote them, so neither the renderer's nor the visitor's time zone is in them.
  check(
    '/contact opening hours',
    contactPage.body.includes('Thứ sáu – Thứ bảy: 07:00–11:30, 13:00–22:00\nChủ nhật: Nghỉ') && contactPage.body.includes('Giờ làm việc'),
  )
  // The lead form is rendered with its consent wording, so the visitor reads it before the page hydrates.
  check('/contact lead form', contactPage.body.includes('Tôi đồng ý để Vietstar Test liên hệ') && contactPage.body.includes('Gửi yêu cầu'))

  const dashboard = await page('/dashboard')
  check('/dashboard client-rendered', dashboard.status === 200 && !dashboard.body.includes('Tổng quan'))
  check('/dashboard X-Robots-Tag', dashboard.headers.get('x-robots-tag') === 'noindex, nofollow')
  // Same-origin form posts (sign-out) must carry Origin; no-referrer would make browsers send `Origin: null`.
  check(
    '/dashboard Referrer-Policy',
    dashboard.headers.get('referrer-policy') === 'same-origin',
    dashboard.headers.get('referrer-policy') ?? '',
  )
  check('/dashboard referrer meta', dashboard.html.includes('<meta name="referrer" content="same-origin">'))
  // Content-Security-Policy on server-rendered and client-rendered documents: inline scripts only by hash, and every
  // inline script of the document named.
  for (const [path, doc] of [
    ['/', home],
    ['/dashboard', dashboard],
  ] as const) {
    const policy = doc.headers.get('content-security-policy') ?? ''
    const scriptSrc = /script-src ([^;]+)/.exec(policy)?.[1] ?? ''
    check(
      `${path} CSP frame-ancestors and object-src`,
      policy.includes("frame-ancestors 'none'") && policy.includes("object-src 'none'"),
      policy,
    )
    check(`${path} CSP has no unsafe script source`, scriptSrc.startsWith("'self'") && !/unsafe-(inline|eval)/.test(scriptSrc), scriptSrc)
    const inline = [...doc.html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi)].filter(
      ([, attributes = '', body = '']) => !/\bsrc\s*=|application\/(ld\+)?json/i.test(attributes) && body.trim() !== '',
    )
    const hashed = inline.every(([, , body = '']) =>
      scriptSrc.includes(`'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`),
    )
    check(`${path} CSP names its ${inline.length} inline script(s)`, inline.length > 0 && hashed, scriptSrc)
    check(`${path} X-Frame-Options`, doc.headers.get('x-frame-options') === 'DENY')
  }
  // Canonical addresses (legacy trailing_slashes_redirect_to_the_canonical_address) and no off-site redirect.
  for (const [from, to] of [
    ['/products/abc/?ref=x', '/products/abc?ref=x'],
    ['/contact//', '/contact'],
    ['//evil.example/', '/evil.example'],
    ['/%5Cevil.example/', '/%5Cevil.example'],
  ] as const) {
    const moved = await fetch(`${base}${from}`, { redirect: 'manual' })
    check(
      `${from} moves to ${to}`,
      moved.status === 301 && moved.headers.get('location') === to,
      `${moved.status} ${moved.headers.get('location')}`,
    )
  }
  // Build files cached by kind (legacy build_files_are_cached_by_kind).
  const script = /<script src="(main-[^"]+\.js)"/.exec(home.html)?.[1] ?? ''
  const asset = await fetch(`${base}/${script}`)
  check(
    'hashed build file cached for a year',
    asset.status === 200 && asset.headers.get('cache-control') === 'public, max-age=31536000, immutable',
    `${script} ${asset.headers.get('cache-control')}`,
  )
  // Scripts and styles leave as the copies `bun run precompress` wrote; other clients get the plain file.
  const brotli = await fetch(`${base}/${script}`, { headers: { 'Accept-Encoding': 'gzip, deflate, br, zstd' } })
  check(
    'a script is sent as Brotli to a browser',
    brotli.headers.get('content-encoding') === 'br' &&
      brotli.headers.get('vary') === 'Accept-Encoding' &&
      (brotli.headers.get('content-type') ?? '').startsWith('text/javascript') &&
      brotli.headers.get('cache-control') === 'public, max-age=31536000, immutable' &&
      (await brotli.text()).length > 100_000,
    `${brotli.headers.get('content-encoding')} ${brotli.headers.get('vary')} ${brotli.headers.get('content-type')}`,
  )
  const gzip = await fetch(`${base}/${script}`, { headers: { 'Accept-Encoding': 'gzip' } })
  check(
    'a script is sent as gzip without Brotli',
    gzip.headers.get('content-encoding') === 'gzip',
    gzip.headers.get('content-encoding') ?? '',
  )
  const plain = await fetch(`${base}/${script}`, { headers: { 'Accept-Encoding': 'identity' } })
  check(
    'a script is sent plain to a client that accepts no coding',
    plain.headers.get('content-encoding') === null && plain.headers.get('vary') === 'Accept-Encoding',
    plain.headers.get('content-encoding') ?? '',
  )
  // Pages carry a gzip copy made once in the renderer (compressed-page.ts).
  const compressedHome = await fetch(`${base}/`, { headers: { 'Accept-Encoding': 'gzip, deflate, br, zstd' } })
  check(
    '/ is sent as gzip to a browser',
    compressedHome.headers.get('content-encoding') === 'gzip' &&
      compressedHome.headers.get('vary') === 'Accept-Encoding' &&
      (await compressedHome.text()).includes('Máy xay Mahlkönig EK43'),
    `${compressedHome.headers.get('content-encoding')} ${compressedHome.headers.get('vary')}`,
  )
  const plainHome = await fetch(`${base}/`, { headers: { 'Accept-Encoding': 'identity' } })
  check(
    '/ is sent plain to a client that accepts no coding',
    plainHome.headers.get('content-encoding') === null && plainHome.headers.get('vary') === 'Accept-Encoding',
    plainHome.headers.get('content-encoding') ?? '',
  )
  // With a catalog revision the renderer keeps its pages (page-cache.ts), as it does behind the real API.
  backend.revision('smoke-1')
  const identity = { 'Accept-Encoding': 'identity' }
  // PERF-011: a campaign parameter changes nothing in the page, so it is served from the page's cache entry.
  const kept = await (await fetch(`${base}/`, { headers: identity })).text()
  const tagged = await fetch(`${base}/?utm_source=smoke&fbclid=1`, { headers: identity })
  check('/?utm_source is the page of /', tagged.status === 200 && (await tagged.text()) === kept)
  // PERF-012: each form of a page has a strong validator, and a repeat view costs headers only.
  const list = await fetch(`${base}/products`, { headers: identity })
  const listBody = await list.text()
  const etag = list.headers.get('etag') ?? ''
  const listGzip = await fetch(`${base}/products`, { headers: { 'Accept-Encoding': 'gzip' } })
  check(
    '/products carries a strong validator for each coding',
    /^"[\w-]{22}"$/.test(etag) && listGzip.headers.get('etag') === etag.replace(/"$/, '.gz"'),
    `${etag} ${listGzip.headers.get('etag')}`,
  )
  const repeat = await fetch(`${base}/products?utm_source=smoke`, { headers: { ...identity, 'If-None-Match': etag } })
  check(
    '/products answers its validator with 304 and no body',
    repeat.status === 304 &&
      repeat.headers.get('etag') === etag &&
      repeat.headers.get('cache-control') === 'no-cache' &&
      repeat.headers.get('content-type') === null &&
      (await repeat.text()) === '',
    `${repeat.status} ${repeat.headers.get('etag')}`,
  )
  const other = await fetch(`${base}/products?q=khong-co`, { headers: { ...identity, 'If-None-Match': etag } })
  check('another page does not answer that validator', other.status === 200 && (await other.text()) !== listBody, String(other.status))
  const headOnly = await fetch(`${base}/products`, { method: 'HEAD', headers: identity })
  check(
    'HEAD /products answers the headers of the page',
    headOnly.status === 200 && headOnly.headers.get('etag') === etag && (await headOnly.text()) === '',
    `${headOnly.status} ${headOnly.headers.get('etag')}`,
  )
  const missingTag = await fetch(`${base}/products/khong-co`, { headers: identity })
  check('a page that is not found has no validator', missingTag.status === 404 && missingTag.headers.get('etag') === null)
  backend.revision(undefined)
  // PERF-005: only the Vietnamese and Latin subsets are declared (styles/fonts.css), so only they are preloaded.
  const fontPreloads = [...home.html.matchAll(/<link\b[^>]*rel="preload"[^>]*>/g)]
    .map((match) => match[0])
    .filter((link) => link.includes('as="font"'))
  check(
    '/ preloads the Latin and Vietnamese fonts only',
    fontPreloads.length === 6 && fontPreloads.every((link) => /-(latin|vietnamese)-\d00-normal/.test(link)),
    `${fontPreloads.length} font preloads`,
  )
  const icon = await fetch(`${base}/favicon.svg`)
  check('favicon cached for an hour', icon.headers.get('cache-control') === 'public, max-age=3600', icon.headers.get('cache-control') ?? '')
  const gone = await fetch(`${base}/chunk-GONE1234.js`)
  check('a missing build file is a plain 404', gone.status === 404 && !(await gone.text()).includes('<html'), String(gone.status))
  const unknown = await page('/khong-co-trang-nay')
  check('unknown path 404', unknown.status === 404, String(unknown.status))
  const unknownStaff = await page('/admin/khong-co')
  check('unknown staff path 404', unknownStaff.status === 404, String(unknownStaff.status))
  for (const area of ['/admin', '/operations']) {
    const opened = await fetch(`${base}${area}`, { redirect: 'manual' })
    const target = opened.headers.get('location')
    check(`${area} moves to the dashboard`, opened.status === 302 && target === '/dashboard', `${opened.status} ${target}`)
  }

  check('no visitor cookie reaches the API', backend.headers.length > 0 && backend.headers.every((h) => h.cookie === undefined))

  backend.fail(true)
  const down = await page('/products')
  check('/products 503 on catalog failure', down.status === 503, String(down.status))
  check('/products error body', down.body.includes('Không thể tải dữ liệu'))
} finally {
  const stopped = await stack.stop()
  // A container stop sends SIGTERM to the renderer as PID 1: it must exit cleanly, not wait to be killed.
  if (process.platform !== 'win32') {
    check(
      'SIGTERM stops the renderer cleanly',
      stopped.code === 0 && stopped.milliseconds < 5_000,
      `exit ${String(stopped.code)} after ${String(stopped.milliseconds)} ms`,
    )
  }
}

// Browser telemetry (telemetry-tag.ts): the pages above had no tag; with the setting every page has one, under a policy
// that is otherwise the same.
{
  const measured = await startPublicStack({
    port: randomInt(4810, 4990),
    publicUrl: PUBLIC_URL,
    env: { VIETSTAR_BROWSER_TELEMETRY_SAMPLE: '0.25', VIETSTAR_RELEASE: 'sha-smoke' },
  })
  try {
    for (const path of ['/', '/dashboard']) {
      const html = await (await fetch(`${measured.base}${path}`)).text()
      check(`${path} carries the telemetry tag`, html.includes('<meta name="vietstar-telemetry" content="0.25;sha-smoke"></head>'))
    }
  } finally {
    await measured.stop()
  }
}

// Google Analytics (analytics-tag.ts): the pages above had nothing of it; with a measurement id the website has the tag,
// a policy that allows Google and the privacy page, and the staff pages still have none of it.
{
  const measured = await startPublicStack({
    port: randomInt(4810, 4990),
    publicUrl: PUBLIC_URL,
    env: { VIETSTAR_ANALYTICS_ID: 'G-SMOKE12345' },
  })
  try {
    for (const [path, website] of [
      ['/', true],
      ['/privacy', true],
      ['/%70roducts', true],
      ['/products;x=1', true],
      ['/dashboard', false],
      ['/login', false],
    ] as const) {
      const response = await fetch(`${measured.base}${path}`)
      const html = await response.text()
      check(`${path} with analytics has status 200`, response.status === 200, String(response.status))
      check(
        `${path} ${website ? 'carries' : 'does not carry'} the analytics tag`,
        html.includes('<meta name="vietstar-analytics" content="G-SMOKE12345"></head>') === website,
      )
      const policy = response.headers.get('content-security-policy') ?? ''
      check(`${path} policy ${website ? 'allows' : 'does not allow'} Google`, policy.includes('googletagmanager') === website, policy)
      check(`${path} asks Google for nothing itself`, !/(src|href)="https:\/\/[^"]*google/.test(html))
    }
    const home = await (await fetch(`${measured.base}/`)).text()
    check('/ links to the privacy page', home.includes('href="/privacy"'))
  } finally {
    await measured.stop()
  }
}

const failures = results.filter((result) => !result.passed).map(({ name, detail }) => (detail ? `${name}: ${detail}` : name))
console.log(`SSR smoke: ${results.length - failures.length} passed, ${failures.length} failed`)
for (const failure of failures) console.error(`  FAIL ${failure}`)
process.exit(failures.length === 0 ? 0 : 1)
