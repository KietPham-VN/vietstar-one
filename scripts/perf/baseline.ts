// Performance baseline of a candidate stack (docs/plans/application-performance-quick-wins.md, batch B0).
// Read-mostly: it measures transfer sizes, latency under load, container CPU and memory, and the idle database
// activity of one isolated, disposable stack, and prints one JSON report. With an account it also seeds synthetic
// products, measures authenticated calls and uploads images. Never point it at DEMO or a shared stack.
//
//   node scripts/perf/baseline.ts                     anonymous phases
//   <password> | PERF_USERNAME=admin node scripts/perf/baseline.ts      all phases; the password arrives on stdin
//
// PERF_URL (https://bench.candidate.vietstar.test:18444), PERF_ADDRESS (127.0.0.1), PERF_PREFIX
// (vietstar-candidate-bench), PERF_DURATION_MS (15000 per load phase), PERF_CONCURRENCY (8), PERF_PRODUCTS (24),
// PERF_PHASES (comma-separated: transfer, load, staff, upload, idle; all by default), PERF_ACCEPT_ENCODING (what the
// load phases ask for; a current browser's list by default), PERF_LABEL, PERF_OUT (a file).
import { execFile, execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { deflateSync } from 'node:zlib'
import { Caller, keepAlive, pbBytes, pbFields, pbInt, pbString, send, type Reply, type Target } from './client.ts'
import { afterSetUp, cpuCounters, cpuDelta, mebibytes, summarize, type CpuCounters, type LoadSummary } from './stats.ts'

const target: Target = { origin: new URL(process.env.PERF_URL ?? 'https://bench.candidate.vietstar.test:18444'), address: process.env.PERF_ADDRESS ?? '127.0.0.1', ca: '' }
const prefix = process.env.PERF_PREFIX ?? 'vietstar-candidate-bench'
const duration = Number(process.env.PERF_DURATION_MS ?? 15000)
const concurrency = Number(process.env.PERF_CONCURRENCY ?? 8)
const productCount = Number(process.env.PERF_PRODUCTS ?? 24)
const phases = new Set((process.env.PERF_PHASES ?? 'transfer,load,staff,upload,idle').split(','))
const username = process.env.PERF_USERNAME ?? ''
const password = username ? (await new Promise<string>((resolve) => {
  let text = ''
  process.stdin.on('data', (chunk) => (text += chunk)).on('end', () => resolve(text.trim()))
})) : ''
if (username && !password) throw new Error('PERF_USERNAME needs the password on standard input')
if (!/^vietstar-candidate-[a-z0-9]+$/.test(prefix)) throw new Error('PERF_PREFIX must name a named candidate instance, never the shared stack, DEV or DEMO')
// The TLS front issues its certificate from its own CA, new with each instance: its root is read from the container
// (a public certificate), so the connection is verified like any other.
target.ca = docker(['exec', `${prefix}-tls`, 'cat', '/data/caddy/pki/authorities/local/root.crt'])
if (!target.ca.includes('BEGIN CERTIFICATE')) throw new Error(`cannot read the CA certificate of ${prefix}-tls; is the instance up?`)

const BROWSER_ENCODINGS = process.env.PERF_ACCEPT_ENCODING ?? 'gzip, deflate, br, zstd'
const note = (text: string) => process.stderr.write(`${text}\n`)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// --- Docker: CPU and memory of the stack's containers ---------------------------------------------------------

// S4036 (a command found through PATH) is a false positive at the two calls below: this is an operator's tool on a
// developer machine, and the Docker CLI it must drive is the operator's own, which has no fixed path across
// Windows, macOS and Linux. Nothing here runs in the application or in CI.
function docker(args: string[]): string {
  try {
    return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) // NOSONAR
  } catch {
    return ''
  }
}

/** Docker without blocking the event loop: the load loops keep their timing while a sample is taken. */
function dockerLater(args: string[]): Promise<string> {
  return new Promise((resolve) => execFile('docker', args, { encoding: 'utf8' }, (error, stdout) => resolve(error ? '' : stdout))) // NOSONAR
}

interface Usage { cpuPercent: number; memoryMiB: number }

async function stats(): Promise<Record<string, Usage>> {
  const usage: Record<string, Usage> = {}
  for (const line of (await dockerLater(['stats', '--no-stream', '--format', '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}'])).split('\n')) {
    const [name, cpu, memory] = line.split('\t')
    if (name?.startsWith(`${prefix}-`) && cpu && memory) usage[name.slice(prefix.length + 1)] = { cpuPercent: Number.parseFloat(cpu), memoryMiB: mebibytes(memory) }
  }
  return usage
}

/** Samples docker stats until `stop` is called; returns each container's peak. */
function watch(): () => Promise<Record<string, Usage>> {
  let running = true
  const peak: Record<string, Usage> = {}
  const loop = (async () => {
    while (running) {
      for (const [name, usage] of Object.entries(await stats())) {
        const seen = peak[name] ?? { cpuPercent: 0, memoryMiB: 0 }
        peak[name] = { cpuPercent: Math.max(seen.cpuPercent, usage.cpuPercent), memoryMiB: Math.max(seen.memoryMiB, usage.memoryMiB) }
      }
      await sleep(200)
    }
  })()
  return async () => {
    running = false
    await loop
    return peak
  }
}

// The two Caddy containers are the measured ceiling: their cgroup counters give exact CPU time and throttling.
const CGROUP_CONTAINERS = ['caddy', 'tls', 'postgres']
function cgroups(): Record<string, CpuCounters> {
  return Object.fromEntries(CGROUP_CONTAINERS.map((name) => [name, cpuCounters(docker(['exec', `${prefix}-${name}`, 'cat', '/sys/fs/cgroup/cpu.stat']))]))
}

function limits(): Record<string, { cpus: number; memoryMiB: number }> {
  const result: Record<string, { cpus: number; memoryMiB: number }> = {}
  const names = docker(['ps', '--filter', `label=io.vietstar-one.instance=${prefix}`, '--format', '{{.Names}}']).split('\n').filter(Boolean)
  for (const name of names) {
    const [cpus, memory] = docker(['inspect', '--format', '{{.HostConfig.NanoCpus}} {{.HostConfig.Memory}}', name]).trim().split(' ')
    result[name.slice(prefix.length + 1)] = { cpus: Number(cpus) / 1e9, memoryMiB: Number(memory) / (1024 * 1024) }
  }
  return result
}

/** Committed transactions of the application database; the password stays inside the container. */
function commits(): number {
  const sql = 'SELECT xact_commit FROM pg_stat_database WHERE datname = current_database()'
  const script = `PGPASSWORD="$(cat "$POSTGRES_PASSWORD_FILE")" psql -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -qAtc "${sql}"`
  return Number(docker(['exec', `${prefix}-postgres`, 'sh', '-c', script]).trim())
}

// --- Phases -----------------------------------------------------------------------------------------------------

interface TransferRow { path: string; acceptEncoding: string; status: number; bytes: number; contentEncoding: string; vary: string; cacheControl: string; etag: boolean; contentType: string }

async function transfer(paths: string[]): Promise<TransferRow[]> {
  const rows: TransferRow[] = []
  for (const path of paths) {
    for (const acceptEncoding of ['identity', 'gzip', 'zstd', 'br', BROWSER_ENCODINGS]) {
      const reply = await send(target, path, { headers: { 'Accept-Encoding': acceptEncoding } })
      const header = (name: string) => reply.headers[name]?.toString() ?? ''
      rows.push({
        path, acceptEncoding, status: reply.status, bytes: reply.body.length, contentEncoding: header('content-encoding'), vary: header('vary'),
        cacheControl: header('cache-control'), etag: header('etag') !== '', contentType: header('content-type'),
      })
    }
  }
  return rows
}

interface LoadRow extends LoadSummary { name: string; concurrency: number; bytesPerResponse: number; containers: Record<string, Usage>; cpu: Record<string, CpuCounters> }

/** `concurrency` closed loops, each on its own kept-alive connection, for the phase duration after a warm-up. */
async function load(name: string, connections: number, call: (index: number, worker: number) => Promise<{ ok: boolean; bytes: number; setUpMs?: number }>, ms = duration): Promise<LoadRow> {
  note(`  ${name} (c${connections}, ${ms / 1000} s)`)
  for (let i = 0; i < connections * 2; i++) await call(i, i % connections).catch(() => undefined)
  const latencies: number[] = []
  let errors = 0
  let bytes = 0
  let next = connections * 2
  // Time a call spent preparing (a new draft for the uploads): in neither its latency nor the measured interval.
  let setUp = 0
  const before = cgroups()
  const stop = watch()
  const started = performance.now()
  const deadline = started + ms
  await Promise.all(
    Array.from({ length: connections }, async (_, worker) => {
      while (performance.now() < deadline) {
        const at = performance.now()
        try {
          const result = await call(next++, worker)
          setUp += result.setUpMs ?? 0
          if (result.ok) {
            latencies.push(performance.now() - at - (result.setUpMs ?? 0))
            bytes += result.bytes
          } else errors++
        } catch {
          errors++
        }
      }
    }),
  )
  const elapsed = performance.now() - started - setUp / connections
  const after = cgroups()
  const containers = await stop()
  const cpu = Object.fromEntries(CGROUP_CONTAINERS.map((container) => [container, cpuDelta(before[container] as CpuCounters, after[container] as CpuCounters)]))
  return { name, concurrency: connections, ...summarize(latencies, errors, elapsed), bytesPerResponse: latencies.length ? Math.round(bytes / latencies.length) : 0, containers, cpu }
}

const page = (reply: Reply) => ({ ok: reply.status === 200, bytes: reply.body.length })

/** A PNG the server accepts: `noisy` fills it with random pixels, so the file is about width x height x 3 bytes. */
function png(width: number, height: number, noisy: boolean): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    let crc = 0xffffffff
    for (const byte of body) crc = (table[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8)
    const frame = Buffer.alloc(8 + body.length)
    frame.writeUInt32BE(data.length, 0)
    body.copy(frame, 4)
    frame.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 4 + body.length)
    return frame
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const pixels = noisy ? randomBytes(height * (1 + width * 3)) : Buffer.alloc(height * (1 + width * 3), 0x7f)
  for (let y = 0; y < height; y++) pixels[y * (1 + width * 3)] = 0
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels, { level: noisy ? 0 : 6 })), chunk('IEND', Buffer.alloc(0))])
}

const product = (reply: { message: Buffer }) => {
  const fields = pbFields((pbFields(reply.message).get(1)?.[0] as Buffer | undefined) ?? Buffer.alloc(0))
  return { id: (fields.get(1)?.[0] as Buffer | undefined)?.toString('utf8') ?? '', version: (fields.get(14)?.[0] as bigint | undefined) ?? 0n }
}

/** Synthetic published products `bench-001`..; existing ones are left as they are. Returns one draft for uploads. */
async function seed(staff: Caller): Promise<{ id: string; version: bigint }> {
  const service = 'vietstar.catalog.v1.ProductService'
  const fields = (slug: string, index: number) =>
    Buffer.concat([
      pbString(1, slug), pbString(2, `Máy pha cà phê thử nghiệm ${index}`), pbString(3, 'Vietstar'), pbString(4, `B-${index}`), pbInt(5, 1 + (index % 6)), pbInt(6, 1 + (index % 3)),
      pbString(7, 'Sản phẩm tổng hợp cho phép đo hiệu năng.'), pbString(8, 'Mô tả tổng hợp. '.repeat(40)), pbInt(10, 1_000_000 * (index + 1)),
    ])
  const cover = png(640, 480, false)
  let created = 0
  for (let index = 1; index <= productCount; index++) {
    const slug = `bench-${String(index).padStart(3, '0')}`
    const made = await staff.rpc(`${service}/CreateProduct`, pbBytes(1, fields(slug, index)))
    // Only a duplicate slug (ALREADY_EXISTS) is a product from an earlier run; anything else is a failed set-up.
    if (made.status === '200/6') {
      // An earlier run may have stopped between creating and publishing: the public catalogue must have it.
      const shown = await staff.rpc('vietstar.catalog.v1.PublicCatalogService/GetPublishedProduct', pbString(1, slug))
      if (!shown.ok) throw new Error(`the product ${slug} exists but is not published (${shown.status}): remove the instance and seed again`)
      continue
    }
    if (!made.ok) throw new Error(`creating a seeded product answered ${made.status}`)
    let current = product(made)
    current = product(await staff.rpc(`${service}/UploadProductImage`, Buffer.concat([pbString(1, current.id), pbInt(2, current.version), pbBytes(3, cover), pbString(4, 'Ảnh thử nghiệm')])))
    const published = await staff.rpc(`${service}/PublishProduct`, Buffer.concat([pbString(1, current.id), pbInt(2, current.version)]))
    if (!published.ok) throw new Error(`publishing a seeded product answered ${published.status}`)
    created++
  }
  note(`  seeded ${created} products (${productCount - created} were there)`)
  return newDraft(staff)
}

const UPLOADS_PER_PRODUCT = 6

/** An unpublished product for the upload phase: its photos never reach the public pages. */
async function newDraft(staff: Caller): Promise<{ id: string; version: bigint }> {
  const slug = `bench-upload-${Date.now()}`
  const fields = Buffer.concat([pbString(1, slug), pbString(2, 'Sản phẩm thử tải ảnh'), pbInt(5, 1), pbInt(6, 1), pbInt(10, 1_000_000)])
  const draft = await staff.rpc('vietstar.catalog.v1.ProductService/CreateProduct', pbBytes(1, fields))
  if (!draft.ok) throw new Error(`creating the upload product answered ${draft.status}`)
  return product(draft)
}

// --- The run --------------------------------------------------------------------------------------------------

const report: Record<string, unknown> = {
  label: process.env.PERF_LABEL ?? '',
  commit: docker(['inspect', '--format', '{{.Config.Image}}', `${prefix}-server-blue`]).trim(),
  at: new Date().toISOString(),
  url: target.origin.origin,
  durationMs: duration,
  concurrency,
  limits: limits(),
}
const agent = keepAlive(concurrency * 2)
const browser = { 'Accept-Encoding': BROWSER_ENCODINGS }
const get = (path: string, worker?: number) => send(target, path, { agent, headers: browser }).then(page)
let staff: Caller | undefined
let draft: { id: string; version: bigint } | undefined
if (username) {
  staff = new Caller(target, agent)
  await staff.signIn(username, password)
  note('signed in')
  draft = await seed(staff)
}

const home = (await send(target, '/')).body.toString('utf8')
const assets = [...new Set([...home.matchAll(/(?:src|href)="\/?([\w./-]+\.(?:js|css|woff2))"/g)].map((match) => `/${match[1]}`))]
const products = (await send(target, '/products')).body.toString('utf8')
const media = /\/media\/catalog\/[0-9a-f-]+\/thumbnail/.exec(products)?.[0]
const slug = /href="(\/products\/[a-z0-9-]+)"/.exec(products)?.[1]
const mainScript = assets.find((path) => /\/main-/.test(path)) ?? '/'

if (phases.has('transfer')) {
  note('transfer')
  const paths = ['/', '/products', '/contact', ...(slug ? [slug] : []), ...assets, ...(media ? [media] : []), '/images/storefront/showroom-machine.webp']
  report.transfer = await transfer(paths)
  report.fontPreloads = (home.match(/rel="preload" as="font"/g) ?? []).length
}

const rows: LoadRow[] = []
if (phases.has('load')) {
  note('load')
  const anonymous = new Caller(target, agent)
  const listed = () => anonymous.rpc('vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts').then((reply) => ({ ok: reply.ok, bytes: reply.bytes }))
  rows.push(await load('page / (cached)', 1, () => get('/')))
  rows.push(await load('page / (cached)', concurrency, () => get('/')))
  rows.push(await load('page /products (cached)', concurrency, () => get('/products')))
  if (slug) rows.push(await load('page product detail (cached)', concurrency, () => get(slug)))
  rows.push(await load('page /products?q= (uncached)', concurrency, (index) => get(`/products?q=bench${Date.now()}x${index}`)))
  rows.push(await load('main script', concurrency, () => get(mainScript)))
  if (media) rows.push(await load('catalog thumbnail', concurrency, () => get(media)))
  rows.push(await load('ListPublishedProducts', concurrency, listed))
  rows.push(await load('ListPublishedProducts', concurrency * 2, listed))
  rows.push(await load('search "may pha"', concurrency, () => anonymous.rpc('vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts', pbString(5, 'may pha')).then((reply) => ({ ok: reply.ok, bytes: reply.bytes }))))
  rows.push(await load('healthz at the edge', concurrency, () => get('/healthz')))
}
if (phases.has('staff') && staff) {
  note('staff')
  const signedIn = staff
  const call = (method: string, message?: Uint8Array) => () => signedIn.rpc(method, message).then((reply) => ({ ok: reply.ok, bytes: reply.bytes }))
  rows.push(await load('GetCurrentUser', concurrency * 2, call('vietstar.identity.v1.AuthService/GetCurrentUser')))
  rows.push(await load('ListUsers', concurrency * 2, call('vietstar.identity.v1.UserService/ListUsers')))
  rows.push(await load('ListProducts (staff)', concurrency * 2, call('vietstar.catalog.v1.ProductService/ListProducts')))
  // Sign-in, sequential: the whole OIDC code flow with Argon2id at Keycloak.
  const timings: number[] = []
  for (let i = 0; i < 5; i++) {
    const at = performance.now()
    await new Caller(target).signIn(username, password)
    timings.push(performance.now() - at)
  }
  report.signIn = summarize(timings, 0, timings.reduce((sum, ms) => sum + ms, 0))
}
if (phases.has('upload') && staff && draft) {
  note('upload')
  const signedIn = staff
  const large = png(1900, 1500, true)
  let current = draft
  let held = 0
  // A product holds a limited number of photos: move to a new draft before the limit. That time is reported apart,
  // also when the call fails, so that the row measures uploads only.
  const upload = () =>
    afterSetUp(
      async () => {
        if (held < UPLOADS_PER_PRODUCT) return
        current = await newDraft(signedIn)
        held = 0
      },
      async () => {
        const reply = await signedIn.rpc('vietstar.catalog.v1.ProductService/UploadProductImage', Buffer.concat([pbString(1, current.id), pbInt(2, current.version), pbBytes(3, large), pbString(4, 'Ảnh lớn')]))
        if (reply.ok) {
          current = product(reply)
          held++
        }
        return { ok: reply.ok, bytes: reply.bytes }
      },
    )
  // Sequential uploads alone, then the same while visitors browse: the second row is the visitors'.
  report.uploadBytes = large.length
  rows.push(await load('upload large image', 1, upload, Math.min(duration, 12000)))
  let uploading = true
  const background = (async () => {
    while (uploading) await upload().catch(() => undefined)
  })()
  rows.push(await load('page /products (cached) during uploads', concurrency, () => get('/products')))
  rows.push(await load('ListPublishedProducts during uploads', concurrency, () => signedIn.rpc('vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts').then((reply) => ({ ok: reply.ok, bytes: reply.bytes }))))
  uploading = false
  await background
}
report.load = rows
if (phases.has('idle')) {
  note('idle (60 s)')
  await sleep(5000)
  const before = commits()
  const samples: Record<string, Usage>[] = []
  const until = Date.now() + 60_000
  while (Date.now() < until) {
    samples.push(await stats())
    await sleep(3000)
  }
  const mean = (name: string, key: keyof Usage) => Number((samples.reduce((sum, sample) => sum + (sample[name]?.[key] ?? 0), 0) / samples.length).toFixed(2))
  report.idle = {
    commitsPerMinute: commits() - before,
    containers: Object.fromEntries(Object.keys(samples[0] ?? {}).map((name) => [name, { cpuPercent: mean(name, 'cpuPercent'), memoryMiB: mean(name, 'memoryMiB') }])),
  }
}
agent.destroy()
const json = `${JSON.stringify(report, null, 2)}\n`
if (process.env.PERF_OUT) {
  mkdirSync(dirname(process.env.PERF_OUT), { recursive: true })
  writeFileSync(process.env.PERF_OUT, json)
}
else process.stdout.write(json)
for (const row of rows) note(`${row.name.padEnd(42)} c${String(row.concurrency).padEnd(3)} ${String(row.perSecond).padStart(7)}/s  p50 ${row.p50}  p95 ${row.p95}  p99 ${row.p99}  errors ${row.errors}  caddy ${row.cpu.caddy?.usageSeconds}s cpu, throttled ${row.cpu.caddy?.throttledPeriods}/${row.cpu.caddy?.periods}`)
