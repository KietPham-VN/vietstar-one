// User journeys against a named candidate instance (docs/plans/application-performance-phase-2.md, batch B16):
// visitors browsing the storefront, staff in the management screens, tills taking and preparing orders, and photo
// uploads, as virtual users with think time, in stages of a growing (or spiking) number of users. One JSON report.
// Never point it at DEMO or a shared stack: it creates a branch, a menu, stock, orders and draft products.
//
//   <password> | PERF_USERNAME=admin bun scripts/perf/journeys.ts
//
// Run `task perf:baseline` once before it: that seeds the published products the visitors browse.
//
// PERF_STAGES     virtual users per stage, e.g. "1,5,10,25,50" (default) or "10,100,10" for a spike and its recovery
// PERF_STAGE_MS   measured time of a stage (60000); a stage first takes PERF_SETTLE_MS (10000) to start its users
// PERF_MIX        share of each journey, "public=70,staff=15,pos=10,upload=5" (default); "pos=100" runs one alone
// PERF_THINK      multiplies every think time (1); 0 removes them, which turns users into closed loops
// PERF_USER_CONNECTIONS  connections a user keeps (2). A browser holds one HTTP/2 connection; this client speaks
//                 HTTP/1.1, and a published Docker Desktop port accepted about 1,000 connections at once here
// PERF_STOP_ERRORS (0.05) and PERF_STOP_P95_MS (5000): a stage beyond either ends the run after it
// PERF_URL, PERF_ADDRESS, PERF_PREFIX, PERF_LABEL, PERF_OUT as in baseline.ts. Bun runs it (the generated API client).
import type { DescMessage, MessageInitShape, MessageShape } from '@bufbuild/protobuf'
import { mkdirSync, writeFileSync } from 'node:fs'
import https from 'node:https'
import { dirname, join } from 'node:path'
import { ProductService } from '../../packages/api-client/src/gen/vietstar/catalog/v1/products_pb'
import { AuthService } from '../../packages/api-client/src/gen/vietstar/identity/v1/auth_pb'
import { PermissionService } from '../../packages/api-client/src/gen/vietstar/identity/v1/permissions_pb'
import { RoleService } from '../../packages/api-client/src/gen/vietstar/identity/v1/roles_pb'
import { UserService } from '../../packages/api-client/src/gen/vietstar/identity/v1/users_pb'
import { BranchService } from '../../packages/api-client/src/gen/vietstar/operations/v1/branches_pb'
import { InventoryService } from '../../packages/api-client/src/gen/vietstar/operations/v1/inventory_pb'
import { MenuService } from '../../packages/api-client/src/gen/vietstar/operations/v1/menu_pb'
import { OrderService } from '../../packages/api-client/src/gen/vietstar/operations/v1/orders_pb'
import { PaymentService } from '../../packages/api-client/src/gen/vietstar/operations/v1/payments_pb'
import { RecipeService } from '../../packages/api-client/src/gen/vietstar/operations/v1/recipes_pb'
import { ReportService } from '../../packages/api-client/src/gen/vietstar/operations/v1/reports_pb'
import { ShiftService } from '../../packages/api-client/src/gen/vietstar/operations/v1/shifts_pb'
import { BaseUnit, EnteredUnit } from '../../packages/api-client/src/gen/vietstar/operations/v1/values_pb'
import { Caller, send, type Target } from './client.ts'
import { instance } from './containers.ts'
import { cpuDelta, percentile, type CpuCounters } from './stats.ts'
import { png, random } from './synthetic.ts'

// The protobuf runtime is the API client's dependency, not this folder's: it is resolved from there.
const { create, fromBinary, toBinary } = (await import(Bun.resolveSync('@bufbuild/protobuf', join(import.meta.dirname, '../../packages/api-client')))) as typeof import('@bufbuild/protobuf')

const target: Target = { origin: new URL(process.env.PERF_URL ?? 'https://bench.candidate.vietstar.test:18444'), address: process.env.PERF_ADDRESS ?? '127.0.0.1', ca: '' }
const prefix = process.env.PERF_PREFIX ?? 'vietstar-candidate-bench'
const stages = (process.env.PERF_STAGES ?? '1,5,10,25,50').split(',').map(Number)
const stageMs = Number(process.env.PERF_STAGE_MS ?? 60_000)
const settleMs = Number(process.env.PERF_SETTLE_MS ?? 10_000)
const thinkScale = Number(process.env.PERF_THINK ?? 1)
const userConnections = Number(process.env.PERF_USER_CONNECTIONS ?? 2)
const stopErrors = Number(process.env.PERF_STOP_ERRORS ?? 0.05)
const stopP95 = Number(process.env.PERF_STOP_P95_MS ?? 5000)
const JOURNEYS = ['public', 'staff', 'pos', 'upload'] as const
type Journey = (typeof JOURNEYS)[number]
const mix = Object.fromEntries(
  (process.env.PERF_MIX ?? 'public=70,staff=15,pos=10,upload=5').split(',').map((pair) => {
    const [name, share] = pair.split('=')
    if (!JOURNEYS.includes(name as Journey)) throw new Error(`PERF_MIX names ${JOURNEYS.join(', ')}`)
    return [name, Number(share)]
  }),
) as Partial<Record<Journey, number>>
const username = process.env.PERF_USERNAME ?? ''
const needsAccount = JOURNEYS.some((journey) => journey !== 'public' && (mix[journey] ?? 0) > 0)
const password = username ? (await new Response(Bun.stdin.stream()).text()).trim() : ''
if (needsAccount && !password) throw new Error('the staff, till and upload journeys need PERF_USERNAME and the password on standard input')

const stack = instance(prefix)
target.ca = stack.docker(['exec', `${prefix}-tls`, 'cat', '/data/caddy/pki/authorities/local/root.crt'])
if (!target.ca.includes('BEGIN CERTIFICATE')) throw new Error(`cannot read the CA certificate of ${prefix}-tls; is the instance up?`)

const note = (text: string) => process.stderr.write(`${text}\n`)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const BROWSER = { 'Accept-Encoding': 'gzip, deflate, br, zstd' }

// --- Measurements ---------------------------------------------------------------------------------------------

interface Sample { step: string; at: number; ms: number; ok: boolean; status: string }
const samples: Sample[] = []
const finished: { name: string; at: number }[] = []
const record = (step: string, started: number, ok: boolean, status: string) => samples.push({ step, at: performance.now(), ms: performance.now() - started, ok, status })
const done = (name: string) => finished.push({ name, at: performance.now() })

const NO_REPLY = 'no reply'
/** A call without an answer, with the socket's reason (a refused or reset connection, a timeout). */
const unanswered = (error: unknown) => `${NO_REPLY} (${(error as { code?: string }).code ?? (error instanceof Error ? error.message.slice(0, 40) : 'unknown')})`

interface Method<I extends DescMessage, O extends DescMessage> { name: string; parent: { typeName: string }; input: I; output: O }

/** One unary call with the generated messages, timed under `step`. Throws when it fails, which ends the iteration. */
async function call<I extends DescMessage, O extends DescMessage>(caller: Caller, step: string | null, method: Method<I, O>, init: MessageInitShape<I>): Promise<MessageShape<O>> {
  const started = performance.now()
  let status = NO_REPLY
  try {
    const reply = await caller.rpc(`${method.parent.typeName}/${method.name}`, toBinary(method.input, create(method.input, init)))
    status = reply.status
    if (!reply.ok) throw new Error(`${method.name} answered ${reply.status}`)
    if (step) record(step, started, true, status)
    return fromBinary(method.output, reply.message)
  } catch (error) {
    if (step) record(step, started, false, status === NO_REPLY ? unanswered(error) : status)
    throw error
  }
}

/** One page or file as a browser asks for it; a validator from an earlier answer is sent back, so 304 is a success. */
async function fetchOnce(step: string, agent: https.Agent, path: string, validators?: Map<string, string>): Promise<string> {
  const started = performance.now()
  let status = NO_REPLY
  try {
    const known = validators?.get(path)
    const reply = await send(target, path, { agent, headers: { ...BROWSER, ...(known ? { 'If-None-Match': known } : {}) } })
    status = String(reply.status)
    const ok = reply.status === 200 || (reply.status === 304 && known !== undefined)
    record(step, started, ok, status)
    if (!ok) throw new Error(`${path} answered ${reply.status}`)
    const etag = reply.headers.etag?.toString()
    if (etag) validators?.set(path, etag)
    // The pages are only searched for addresses; a compressed body is of no use for that.
    return reply.headers['content-encoding'] ? '' : reply.body.toString('utf8')
  } catch (error) {
    if (status === NO_REPLY) record(step, started, false, unanswered(error))
    throw error
  }
}

// --- Set-up: what the journeys work on ------------------------------------------------------------------------

interface Till { branch: string; businessDate: string; variants: string[]; modifiers: string[] }

/** The benchmark branch with a small menu, recipes, stock for millions of drinks and an open shift; made once. */
async function till(admin: Caller): Promise<Till> {
  const code = 'PERF1'
  const branches = (await call(admin, null, BranchService.method.listBranches, {})).branches
  let branch = branches.find((one) => one.code === code)?.id
  if (!branch) {
    branch = (await call(admin, null, BranchService.method.createBranch, { code, name: 'Chi nhánh đo tải', address: '1 Lê Lợi, Quận 1' })).branch?.id ?? ''
    const category = (await call(admin, null, MenuService.method.createMenuCategory, { name: 'Cà phê đo tải' })).category?.id ?? ''
    const group = (await call(admin, null, MenuService.method.createModifierGroup, {
      name: 'Thêm đo tải', minSelected: 0, maxSelected: 2, modifiers: [{ name: 'Thêm shot', priceVnd: 10_000n }, { name: 'Ít đá', priceVnd: 0n }],
    })).group
    const ingredient = async (name: string, baseUnit: BaseUnit) => (await call(admin, null, InventoryService.method.createIngredient, { name, baseUnit })).ingredient?.id ?? ''
    const beans = await ingredient('Cà phê hạt đo tải', BaseUnit.GRAM)
    const milk = await ingredient('Sữa đặc đo tải', BaseUnit.MILLILITRE)
    const cup = await ingredient('Ly nhựa đo tải', BaseUnit.PIECE)
    for (const [name, price] of [['Cà phê sữa đá đo tải', 29_000n], ['Bạc xỉu đo tải', 32_000n], ['Cà phê đen đo tải', 25_000n]] as const) {
      let item = (await call(admin, null, MenuService.method.createMenuItem, { categoryId: category, name, variants: [{ name: 'M', priceVnd: price }, { name: 'L', priceVnd: price + 6_000n }] })).item
      item = (await call(admin, null, MenuService.method.setItemModifierGroups, { itemId: item?.id ?? '', groupIds: [group?.id ?? ''], expectedVersion: item?.version ?? 0n })).item
      for (const variant of item?.variants ?? []) {
        await call(admin, null, RecipeService.method.publishRecipe, {
          variantId: variant.id,
          lines: [
            { ingredientId: beans, quantity: { milli: 18_000n }, unit: EnteredUnit.GRAM },
            { ingredientId: milk, quantity: { milli: 30_000n }, unit: EnteredUnit.MILLILITRE },
            { ingredientId: cup, quantity: { milli: 1_000n }, unit: EnteredUnit.PIECE },
          ],
        })
      }
      await call(admin, null, MenuService.method.listBranchMenuItem, { branchId: branch, itemId: item?.id ?? '' })
    }
    await call(admin, null, RecipeService.method.publishModifierRecipe, { modifierId: group?.modifiers[0]?.id ?? '', lines: [{ ingredientId: beans, quantity: { milli: 9_000n }, unit: EnteredUnit.GRAM }] })
    const receive = (ingredientId: string, milli: bigint, unit: EnteredUnit) =>
      call(admin, null, InventoryService.method.receiveStock, { branchId: branch ?? '', ingredientId, quantity: { milli }, unit, unitCost: { microVnd: 250_000_000n }, receivedAt: { seconds: BigInt(Math.floor(Date.now() / 1000)), nanos: 0 }, reference: 'PN-PERF' })
    await receive(beans, 1_000_000_000n, EnteredUnit.KILOGRAM)
    await receive(milk, 1_000_000_000n, EnteredUnit.LITRE)
    await receive(cup, 100_000_000_000n, EnteredUnit.PIECE)
    note(`  made branch ${code} with its menu, recipes and stock`)
  }
  const open = (await call(admin, null, ShiftService.method.getCurrentShift, { branchId: branch }).catch(() => undefined))?.shift
  const shift = open ?? (await call(admin, null, ShiftService.method.openShift, { branchId: branch, openingCashVnd: 0n })).shift
  const items = (await call(admin, null, MenuService.method.getBranchMenu, { branchId: branch })).menu?.categories.flatMap((category) => category.items) ?? []
  const variants = items.flatMap((item) => item.variants.map((variant) => variant.variantId))
  const modifiers = items[0]?.modifierGroups.flatMap((group) => group.modifiers.map((modifier) => modifier.modifierId)) ?? []
  if (variants.length === 0) throw new Error(`branch ${code} has no menu; remove the instance and run again`)
  return { branch, businessDate: shift?.businessDate ?? '', variants, modifiers }
}

interface Site { assets: string[]; products: string[]; images: Map<string, string[]> }

/** The storefront as a visitor finds it: the shared scripts and styles, the product pages and each page's images. */
async function site(): Promise<Site> {
  const text = async (path: string) => (await send(target, path)).body.toString('utf8')
  const home = await text('/')
  const assets = [...new Set([...home.matchAll(/(?:src|href)="\/?([\w./-]+\.(?:js|css|woff2))"/g)].map((match) => `/${match[1]}`))]
  const listing = await text('/products')
  const products = [...new Set([...listing.matchAll(/href="(\/products\/[a-z0-9-]+)"/g)].map((match) => match[1] ?? ''))]
  if (products.length === 0) throw new Error('the storefront lists no product: run task perf:baseline with an account first')
  const pictures = (html: string) => [...new Set([...html.matchAll(/(?:src|srcset)="(\/(?:media|images)\/[^" ,]+)/g)].map((match) => match[1] ?? ''))].slice(0, 8)
  const images = new Map<string, string[]>([['/', pictures(home)], ['/products', pictures(listing)]])
  for (const path of products) images.set(path, pictures(await text(path)))
  return { assets, products, images }
}

// --- The journeys ---------------------------------------------------------------------------------------------

const SEARCHES = ['may pha', 'may xay', 'espresso', 'vietstar', 'ca phe', 'phu kien', 'bench', 'thu nghiem']

interface User { journey: Journey; stop: boolean; running: Promise<void> }

class Stopped extends Error {}

function start(journey: Journey, index: number, delayMs: number, shop: Site, counter: Till | undefined, picture: Buffer): User {
  const next = random(index * 7919 + JOURNEYS.indexOf(journey))
  // A think time between half and one and a half times its mean. A user told to stop leaves at its next pause.
  const think = async (seconds: number) => {
    if (user.stop) throw new Stopped()
    await sleep(seconds * 1000 * thinkScale * (0.5 + next()))
    if (user.stop) throw new Stopped()
  }
  const pick = <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)] as T
  const agent = new https.Agent({ keepAlive: true, maxSockets: userConnections })
  const user: User = { journey, stop: false, running: Promise.resolve() }

  async function visitor() {
    const validators = new Map<string, string>()
    const seen = new Set<string>()
    const open = async (step: string, path: string, pictures = path) => {
      await fetchOnce(step, agent, path, validators)
      // Images, scripts and styles are cached by the browser after their first use.
      const fresh = [...(seen.size === 0 ? shop.assets : []), ...(shop.images.get(pictures) ?? [])].filter((file) => !seen.has(file))
      for (const file of fresh) seen.add(file)
      await Promise.all(fresh.map((file) => fetchOnce(/\.(?:js|css|woff2)$/.test(file) ? 'static file' : 'image', agent, file)))
    }
    while (!user.stop) {
      await open('page home', '/')
      await think(4)
      await open('page product list', '/products')
      await think(5)
      await open('page search', `/products?q=${encodeURIComponent(pick(SEARCHES))}`, '/products')
      await think(4)
      await open('page product', pick(shop.products))
      await think(6)
      await open('page contact', '/contact')
      done('storefront visit')
      await think(5)
    }
  }

  async function signedIn(): Promise<Caller> {
    const caller = new Caller(target, agent)
    const started = performance.now()
    try {
      await caller.signIn(username, password)
      record('sign in', started, true, '200')
    } catch (error) {
      record('sign in', started, false, 'failed')
      throw error
    }
    return caller
  }

  async function manager() {
    const caller = await signedIn()
    const branch = counter?.branch ?? ''
    while (!user.stop) {
      await call(caller, 'current user', AuthService.method.getCurrentUser, {})
      await think(2)
      await call(caller, 'staff product list', ProductService.method.listProducts, {})
      await think(5)
      await call(caller, 'user list', UserService.method.listUsers, {})
      await think(4)
      await Promise.all([call(caller, 'role list', RoleService.method.listRoles, {}), call(caller, 'permission list', PermissionService.method.listPermissions, {})])
      await think(4)
      await call(caller, 'daily report', ReportService.method.getDailyFigures, { branchId: branch, businessDate: counter?.businessDate ?? '' })
      await think(5)
      await call(caller, 'stock balances', InventoryService.method.listStockBalances, { branchId: branch })
      done('management round')
      await think(5)
    }
  }

  async function cashier() {
    const caller = await signedIn()
    const counterNow = counter as Till
    while (!user.stop) {
      let order = (await call(caller, 'create order', OrderService.method.createOrder, { branchId: counterNow.branch })).order
      const lines = 1 + Math.floor(next() * 3)
      for (let line = 0; line < lines; line++) {
        await think(2)
        const modifierIds = next() < 0.3 ? [pick(counterNow.modifiers)] : []
        order = (await call(caller, 'add order line', OrderService.method.addOrderLine, { orderId: order?.id ?? '', variantId: pick(counterNow.variants), quantity: 1 + Math.floor(next() * 2), modifierIds })).order
      }
      // Half of the customers pay when they order, the others when the drinks are handed over.
      const paysFirst = next() < 0.5
      if (paysFirst) await call(caller, 'collect cash', PaymentService.method.collectCashPayment, { orderId: order?.id ?? '' })
      await think(1)
      await call(caller, 'order board', OrderService.method.listActiveOrders, { branchId: counterNow.branch })
      for (const line of order?.lines ?? []) {
        await call(caller, 'start preparation', OrderService.method.startLinePreparation, { lineId: line.id })
        await think(6)
        await call(caller, 'mark prepared', OrderService.method.markLinePrepared, { lineId: line.id })
        await think(1)
        await call(caller, 'mark served', OrderService.method.markLineServed, { lineId: line.id })
      }
      if (!paysFirst) await call(caller, 'collect cash', PaymentService.method.collectCashPayment, { orderId: order?.id ?? '' })
      await call(caller, 'order board', OrderService.method.listActiveOrders, { branchId: counterNow.branch })
      done('order completed')
      await think(3)
    }
  }

  async function photographer() {
    const caller = await signedIn()
    for (let round = 0; !user.stop; round++) {
      // A product takes twelve images: a new draft before that. Drafts never reach the public pages.
      let product = (await call(caller, null, ProductService.method.createProduct, { fields: { slug: `perf-upload-${index}-${Date.now()}-${round}`, name: 'Sản phẩm thử tải ảnh', category: 1, condition: 1, priceVnd: 1_000_000n } })).product
      for (let photo = 0; photo < 6 && !user.stop; photo++) {
        product = (await call(caller, 'upload photo', ProductService.method.uploadProductImage, { productId: product?.id ?? '', expectedVersion: product?.version ?? 0n, content: picture, altText: 'Ảnh thử tải' })).product
        done('photo uploaded')
        await think(20)
      }
    }
  }

  const journeyOf = { public: visitor, staff: manager, pos: cashier, upload: photographer }[journey]
  user.running = (async () => {
    await sleep(delayMs)
    while (!user.stop) {
      // A failed step ends the iteration; the user starts over after a pause, as a person would reload.
      await journeyOf().catch((error: unknown) => (error instanceof Stopped ? undefined : sleep(1000)))
    }
    agent.destroy()
  })()
  return user
}

/** How many users of each journey make up `total`, by the mix; every journey with a share gets at least one. */
function split(total: number): Record<Journey, number> {
  const shares = JOURNEYS.map((journey) => mix[journey] ?? 0)
  const sum = shares.reduce((a, b) => a + b, 0)
  const counts = shares.map((share) => (share > 0 ? Math.max(1, Math.round((total * share) / sum)) : 0))
  // The largest journey absorbs the rounding, so the stage has exactly `total` users whenever it can.
  const largest = shares.indexOf(Math.max(...shares))
  counts[largest] = Math.max(counts[largest] > 0 ? 1 : 0, (counts[largest] ?? 0) + total - counts.reduce((a, b) => a + b, 0))
  return Object.fromEntries(JOURNEYS.map((journey, at) => [journey, counts[at] ?? 0])) as Record<Journey, number>
}

// --- The run --------------------------------------------------------------------------------------------------

const admin = needsAccount ? new Caller(target, new https.Agent({ keepAlive: true, maxSockets: 2 })) : undefined
if (admin) await admin.signIn(username, password)
const counter = admin && ((mix.pos ?? 0) > 0 || (mix.staff ?? 0) > 0) ? await till(admin) : undefined
const shop = await site()
const picture = png(900, 600, true)
note(`storefront: ${shop.products.length} products, ${shop.assets.length} shared files; photo of ${picture.length} bytes`)

const WATCHED = ['caddy', 'tls', 'postgres', 'keycloak']
const DATABASE = `SELECT count(*) FILTER (WHERE state = 'active'), count(*), count(*) FILTER (WHERE wait_event_type = 'Lock') FROM pg_stat_activity WHERE datname = current_database()`
const TOTALS = `SELECT xact_commit, deadlocks, blks_read FROM pg_stat_database WHERE datname = current_database()`
// Events of a type no subscriber takes stay pending until retention removes them: only the routed ones are a backlog.
const OUTBOX = `SELECT count(*), COALESCE(round(extract(epoch FROM now() - min(created_at)) * 1000), 0) FROM outbox_events WHERE state IN ('pending', 'processing') AND event_type IN (SELECT unnest(event_types) FROM outbox_registry)`
const numbers = (text: string) => text.split('|').map(Number)

const users: User[] = []
const reports: Record<string, unknown>[] = []
let stopped = ''
for (const total of stages) {
  const wanted = split(total)
  // Start or stop users until each journey has its share; new users start spread over the settling time.
  let starting = 0
  for (const journey of JOURNEYS) {
    const mine = users.filter((user) => user.journey === journey && !user.stop)
    for (const extra of mine.slice(wanted[journey])) extra.stop = true
    for (let at = mine.length; at < wanted[journey]; at++) {
      users.push(start(journey, users.length, starting++ * Math.min(1000, (settleMs * 0.8) / Math.max(1, total)), shop, counter, picture))
    }
  }
  note(`stage ${total} users ${JSON.stringify(wanted)}: settling ${settleMs / 1000} s, measuring ${stageMs / 1000} s`)
  await sleep(settleMs)

  // Every reading during the run is asynchronous: a blocked event loop would be added to the latency of each call
  // in flight.
  const cpuBefore = await stack.cgroupsLater(WATCHED)
  const totalsBefore = numbers(await stack.sqlLater(TOTALS))
  const from = performance.now()
  const clientBefore = process.cpuUsage()
  const stopWatch = stack.watch()
  let lag = 0
  let tick = performance.now()
  const beat = setInterval(() => {
    lag = Math.max(lag, performance.now() - tick - 100)
    tick = performance.now()
  }, 100)
  const database = { active: 0, connections: 0, waitingOnLocks: 0, outboxPending: 0, outboxOldestMs: 0 }
  while (performance.now() - from < stageMs) {
    await sleep(2000)
    const [active = 0, connections = 0, waiting = 0] = numbers(await stack.sqlLater(DATABASE))
    const [pending = 0, oldest = 0] = numbers(await stack.sqlLater(OUTBOX))
    database.active = Math.max(database.active, active)
    database.connections = Math.max(database.connections, connections)
    database.waitingOnLocks = Math.max(database.waitingOnLocks, waiting)
    database.outboxPending = Math.max(database.outboxPending, pending)
    database.outboxOldestMs = Math.max(database.outboxOldestMs, oldest)
  }
  const to = performance.now()
  clearInterval(beat)
  const seconds = (to - from) / 1000
  const containers = await stopWatch()
  const cpuAfter = await stack.cgroupsLater(WATCHED)
  const totalsAfter = numbers(await stack.sqlLater(TOTALS))
  const client = process.cpuUsage(clientBefore)

  const window = samples.filter((sample) => sample.at >= from && sample.at < to)
  const steps: Record<string, unknown> = {}
  let worstP95 = 0
  for (const step of [...new Set(window.map((sample) => sample.step))].toSorted((a, b) => a.localeCompare(b))) {
    const mine = window.filter((sample) => sample.step === step)
    const latencies = mine.filter((sample) => sample.ok).map((sample) => sample.ms).toSorted((a, b) => a - b)
    const p95 = percentile(latencies, 95)
    worstP95 = Math.max(worstP95, p95)
    steps[step] = {
      count: mine.length, errors: mine.length - latencies.length, perSecond: round(mine.length / seconds),
      p50Ms: round(percentile(latencies, 50)), p95Ms: round(p95), p99Ms: round(percentile(latencies, 99)),
    }
  }
  const failed = window.filter((sample) => !sample.ok)
  const failures: Record<string, number> = {}
  for (const sample of failed) failures[`${sample.step}: ${sample.status}`] = (failures[`${sample.step}: ${sample.status}`] ?? 0) + 1
  const completed: Record<string, number> = {}
  for (const one of finished.filter((entry) => entry.at >= from && entry.at < to)) completed[one.name] = (completed[one.name] ?? 0) + 1
  const errorRate = window.length ? failed.length / window.length : 0
  const report = {
    users: total,
    byJourney: wanted,
    seconds: round(seconds),
    requests: window.length,
    requestsPerSecond: round(window.length / seconds),
    errorRate: Number(errorRate.toFixed(5)),
    unanswered: failed.filter((sample) => sample.status.startsWith(NO_REPLY)).length,
    completedPerMinute: Object.fromEntries(Object.entries(completed).map(([name, count]) => [name, round((count * 60) / seconds)])),
    steps,
    failures,
    containers,
    throttling: Object.fromEntries(WATCHED.map((name) => [name, cpuDelta(cpuBefore[name] as CpuCounters, cpuAfter[name] as CpuCounters)])),
    database: {
      ...database,
      commitsPerSecond: round(((totalsAfter[0] ?? 0) - (totalsBefore[0] ?? 0)) / seconds),
      deadlocks: (totalsAfter[1] ?? 0) - (totalsBefore[1] ?? 0),
      blocksReadFromDisk: (totalsAfter[2] ?? 0) - (totalsBefore[2] ?? 0),
    },
    // The load generator shares the machine with the stack: its own CPU use and the worst delay of its event loop.
    client: { cpuCores: round((client.user + client.system) / 1e6 / seconds), worstLoopDelayMs: round(lag) },
  }
  reports.push(report)
  note(`  ${report.requestsPerSecond} requests/s, errors ${(errorRate * 100).toFixed(2)} %, worst step p95 ${round(worstP95)} ms, client ${report.client.cpuCores} cores`)
  if (errorRate > stopErrors) stopped = `error rate ${(errorRate * 100).toFixed(1)} % at ${total} users`
  else if (worstP95 > stopP95) stopped = `a step's p95 reached ${round(worstP95)} ms at ${total} users`
  if (stopped) break
}
for (const user of users) user.stop = true
await Promise.race([Promise.allSettled(users.map((user) => user.running)), sleep(45_000)])

const json = `${JSON.stringify({
  label: process.env.PERF_LABEL ?? '',
  image: stack.docker(['inspect', '--format', '{{.Config.Image}}', `${prefix}-server-blue`]).trim(),
  at: new Date().toISOString(),
  url: target.origin.origin,
  mix,
  thinkScale,
  stageMs,
  limits: stack.limits(),
  stoppedEarly: stopped,
  stages: reports,
}, null, 2)}\n`
if (process.env.PERF_OUT) {
  mkdirSync(dirname(process.env.PERF_OUT), { recursive: true })
  writeFileSync(process.env.PERF_OUT, json)
} else process.stdout.write(json)
process.exit(0)

function round(value: number): number {
  return Math.round(value * 10) / 10
}
