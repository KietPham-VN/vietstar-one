import { type DescField, type DescMessage, type Message, ScalarType } from '@bufbuild/protobuf'
import { isReflectList, isReflectMap, isReflectMessage, reflect, type ReflectMessage } from '@bufbuild/protobuf/reflect'
import { Code, ConnectError, type Interceptor } from '@connectrpc/connect'

/*
 * Development only. browser-transport.ts imports this module behind
 * `ngDevMode`, so a production build contains none of it (check-bundle.ts
 * fails the build if it does).
 */

/** What the interceptor writes to the console. */
export type RpcDebugMode = 'off' | 'metadata' | 'payload'

/** localStorage key that selects the mode; anything else (or nothing) means `metadata`. */
export const RPC_DEBUG_STORAGE_KEY = 'vietstar:rpc-debug'

/** Response header with the server-generated request ID: the one in the server's log lines and audit rows. */
const REQUEST_ID_HEADER = 'x-request-id'
const ERROR_CODE_TRAILER = 'vietstar-error-code'

/**
 * The only methods whose field values `payload` mode shows: public,
 * unauthenticated reads. Every other method shows the shape of its messages
 * (field names, kinds and sizes) without a single value, so staff data,
 * personal data and business figures never reach the console. Add a method
 * here only if every field of its request and response is public.
 */
export const PAYLOAD_VALUE_ALLOWLIST: ReadonlySet<string> = new Set([
  'vietstar.system.v1.SystemService/Ping',
  'vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts',
  'vietstar.catalog.v1.PublicCatalogService/GetPublishedProduct',
  'vietstar.catalog.v1.PublicCatalogService/GetSiteContact',
])

/** Field names never shown, whatever the method: credentials, tokens, cursors and contact details. */
const SENSITIVE_FIELD =
  /csrf|token|secret|password|passphrase|credential|cookie|session|idempotency|otp|email|phone|address|birth|tax|bank|card|national/i

const REDACTED = '<redacted>'
const MAX_ITEMS = 20
const MAX_TEXT = 200

/** A message as the console shows it: plain values only, never a byte of a `bytes` field. */
export type PayloadView = string | number | boolean | PayloadView[] | { [field: string]: PayloadView }

/** The stored mode; `metadata` when storage is missing, blocked or holds anything else. */
export function readRpcDebugMode(storage?: Pick<Storage, 'getItem'>): RpcDebugMode {
  let stored: string | null = null
  try {
    const source = storage ?? (globalThis as { localStorage?: Storage }).localStorage
    stored = source?.getItem(RPC_DEBUG_STORAGE_KEY) ?? null
  } catch {
    // Storage blocked: the default applies.
  }
  const mode = stored?.trim().toLowerCase()
  return mode === 'off' || mode === 'payload' ? mode : 'metadata'
}

// eslint-disable-next-line sonarjs/function-return-type -- PayloadView is a deliberate union: the JSON-like shape the console shows
function scalarView(type: ScalarType, value: unknown, reveal: boolean): PayloadView {
  // Decided by the schema before anything is serialized: the content is never read.
  if (type === ScalarType.BYTES) return `<bytes ${value instanceof Uint8Array ? value.byteLength : 0}>`
  if (typeof value === 'string') {
    if (!reveal) return `<string ${value.length}>`
    return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}… (${value.length})` : value
  }
  if (typeof value === 'boolean') return reveal ? value : '<bool>'
  if (!reveal) return '<number>'
  return typeof value === 'number' ? value : String(value)
}

/** One element of a singular field, a list or a map, by the kind its schema declares. */
// eslint-disable-next-line sonarjs/function-return-type -- PayloadView is a deliberate union: the JSON-like shape the console shows
function elementView(kind: 'scalar' | 'enum' | 'message', field: DescField, value: unknown, reveal: boolean): PayloadView {
  if (kind === 'message') return isReflectMessage(value) ? messageView(value, reveal) : '<message>'
  if (kind === 'enum') {
    if (!reveal) return '<enum>'
    return field.enum?.values.find((entry) => entry.number === value)?.name ?? String(value)
  }
  return field.scalar === undefined ? '<value>' : scalarView(field.scalar, value, reveal)
}

// eslint-disable-next-line sonarjs/function-return-type -- PayloadView is a deliberate union: the JSON-like shape the console shows
function listView(field: DescField & { fieldKind: 'list' }, value: unknown, reveal: boolean): PayloadView {
  if (!isReflectList(value)) return '<list>'
  // The values of a hidden scalar list say nothing useful; its length does.
  if (!reveal && field.listKind !== 'message') return `<${value.size} items>`
  const items: PayloadView[] = []
  for (const item of value) {
    if (items.length === MAX_ITEMS) {
      items.push(`… ${value.size - MAX_ITEMS} more`)
      break
    }
    items.push(elementView(field.listKind, field, item, reveal))
  }
  return items
}

// eslint-disable-next-line sonarjs/function-return-type -- PayloadView is a deliberate union: the JSON-like shape the console shows
function mapView(field: DescField & { fieldKind: 'map' }, value: unknown, reveal: boolean): PayloadView {
  if (!isReflectMap(value)) return '<map>'
  // Map keys are data (identifiers, names), so a hidden map shows its size only.
  if (!reveal) return `<${value.size} entries>`
  const entries: Record<string, PayloadView> = {}
  for (const [key, entry] of [...value].slice(0, MAX_ITEMS)) {
    entries[String(key)] = elementView(field.mapKind, field, entry, reveal)
  }
  return entries
}

function fieldView(field: DescField, value: unknown, reveal: boolean): PayloadView {
  if (field.fieldKind === 'list') return listView(field, value, reveal)
  if (field.fieldKind === 'map') return mapView(field, value, reveal)
  return elementView(field.fieldKind, field, value, reveal)
}

function messageView(message: ReflectMessage, reveal: boolean): PayloadView {
  const view: Record<string, PayloadView> = {}
  for (const field of message.fields) {
    if (!message.isSet(field)) continue
    view[field.localName] = SENSITIVE_FIELD.test(field.name) ? REDACTED : fieldView(field, message.get(field), reveal)
  }
  return view
}

/**
 * `message` for the console, built from its schema: `bytes` fields become
 * their length, sensitive field names are redacted at every depth, and field
 * values appear only when `reveal` is set (the method is allowlisted).
 */
export function payloadView(schema: DescMessage, message: Message, reveal: boolean): PayloadView {
  return messageView(reflect(schema, message), reveal)
}

export interface RpcDebugOptions {
  /** The mode of each call; read per call, so a change needs no reload. */
  readonly mode?: () => RpcDebugMode
  readonly log?: (failed: boolean, line: string, payload?: Record<string, PayloadView>) => void
  readonly now?: () => number
}

function writeToConsole(failed: boolean, line: string, payload?: Record<string, PayloadView>): void {
  const write = failed ? console.warn : console.info
  if (payload) write(line, payload)
  else write(line)
}

/**
 * Logs one line per call: method, gRPC status, duration and the server's
 * request ID (plus the server's error category on a failure). `payload` mode
 * adds the request and response as `payloadView` builds them. It never logs a
 * header (the CSRF header and cookies included), never changes the request or
 * the response, and rethrows the call's own error.
 */
export function createRpcDebugInterceptor(options: RpcDebugOptions = {}): Interceptor {
  const mode = options.mode ?? readRpcDebugMode
  const log = options.log ?? writeToConsole
  const now = options.now ?? (() => performance.now())

  /** Diagnostics never decide a call's outcome: a formatter or sink that throws is ignored. */
  const quietly = (report: () => void) => {
    try {
      report()
    } catch {
      // The call's own result stands.
    }
  }

  /** A mode source that throws turns the log off for that call. */
  const currentMode = (): RpcDebugMode => {
    try {
      return mode()
    } catch {
      return 'off'
    }
  }

  return (next) => async (req) => {
    const current = currentMode()
    if (current === 'off') return next(req)
    const name = `${req.service.typeName}/${req.method.name}`
    const reveal = PAYLOAD_VALUE_ALLOWLIST.has(name)
    // A clock that throws must not stop the call either; the duration is then unknown.
    let started = Number.NaN
    quietly(() => (started = now()))
    const line = (status: string, id: string | null, detail = '') =>
      `[rpc] ${name} ${status} ${(now() - started).toFixed(1)} ms id=${id ?? '-'}${detail}`
    const request = () =>
      current === 'payload' && !req.stream ? { request: payloadView(req.method.input, req.message, reveal) } : undefined

    let res: Awaited<ReturnType<typeof next>>
    try {
      res = await next(req)
    } catch (error) {
      quietly(() => {
        const failure = ConnectError.from(error)
        const category = failure.metadata.get(ERROR_CODE_TRAILER)
        log(true, line(Code[failure.code], failure.metadata.get(REQUEST_ID_HEADER), category ? ` error=${category}` : ''), request())
      })
      throw error
    }
    quietly(() => {
      const sent = request()
      const payload = sent && !res.stream ? { ...sent, response: payloadView(res.method.output, res.message, reveal) } : sent
      log(false, line('ok', res.header.get(REQUEST_ID_HEADER)), payload)
    })
    return res
  }
}
