// HTTP client of the performance baseline (scripts/perf/baseline.ts). It talks to a candidate stack's TLS front on
// loopback under the stack's public host name, keeps response bodies exactly as they were sent (no decompression,
// so a body's length is the transfer size), and signs in through the BFF and Keycloak as a browser would.
import type { IncomingHttpHeaders } from 'node:http'
import https from 'node:https'

export interface Target {
  /** The stack's public origin, for example https://bench.candidate.vietstar.test:18444. */
  origin: URL
  /** Where that origin listens, for example 127.0.0.1. */
  address: string
  /** The root certificate of the stack's internal CA (PEM): the only authority its certificate is checked against. */
  ca: string
}

export interface Reply {
  status: number
  headers: IncomingHttpHeaders
  body: Buffer
  /** Milliseconds until the first response byte, then until the last. */
  firstByteMs: number
  ms: number
}

export interface Init {
  method?: string
  headers?: Record<string, string>
  body?: Uint8Array
  agent?: https.Agent
}

/** How long a connection may stay silent before a request is given up, so a hung stack cannot hang a phase. */
const RESPONSE_TIMEOUT_MS = 30_000

export const keepAlive = (connections: number) => new https.Agent({ keepAlive: true, maxSockets: connections })

/** One request. The certificate must be for the stack's host name and from the stack's own internal CA. */
export function send(target: Target, path: string, init: Init = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const started = performance.now()
    const request = https.request(
      {
        host: target.address,
        port: target.origin.port || 443,
        servername: target.origin.hostname,
        ca: target.ca,
        path,
        method: init.method ?? 'GET',
        headers: { Host: target.origin.host, ...init.headers },
        agent: init.agent,
        timeout: RESPONSE_TIMEOUT_MS,
      },
      (response) => {
        const firstByteMs = performance.now() - started
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('error', reject)
        response.on('end', () =>
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks), firstByteMs, ms: performance.now() - started }),
        )
      },
    )
    request.on('error', reject)
    // The option only raises the event: ending the request is what rejects the promise.
    request.on('timeout', () => request.destroy(new Error(`no response within ${RESPONSE_TIMEOUT_MS} ms: ${path}`)))
    request.end(init.body)
  })
}

// --- Protocol Buffers: the few messages the baseline sends, written by hand so the script needs no package --------

function varint(value: number | bigint): Buffer {
  const bytes: number[] = []
  for (let rest = BigInt(value); ; rest >>= 7n) {
    if (rest < 0x80n) {
      bytes.push(Number(rest))
      return Buffer.from(bytes)
    }
    bytes.push(Number(rest & 0x7fn) | 0x80)
  }
}

export const pbInt = (field: number, value: number | bigint) => Buffer.concat([varint(field << 3), varint(value)])
export const pbBytes = (field: number, value: Uint8Array) => Buffer.concat([varint((field << 3) | 2), varint(value.length), value])
export const pbString = (field: number, value: string) => pbBytes(field, Buffer.from(value, 'utf8'))

/** The fields of one message: varints as bigint, length-delimited values as bytes. */
export function pbFields(message: Buffer): Map<number, (bigint | Buffer)[]> {
  const fields = new Map<number, (bigint | Buffer)[]>()
  let at = 0
  const readVarint = () => {
    let value = 0n
    for (let shift = 0n; ; shift += 7n) {
      const byte = message[at++] ?? 0
      value |= BigInt(byte & 0x7f) << shift
      if (byte < 0x80) return value
    }
  }
  while (at < message.length) {
    const key = Number(readVarint())
    const wire = key & 7
    let value: bigint | Buffer
    if (wire === 0) value = readVarint()
    else if (wire === 2) {
      const length = Number(readVarint())
      value = message.subarray(at, at + length)
      at += length
    } else if (wire === 1 || wire === 5) {
      const length = wire === 1 ? 8 : 4
      value = message.subarray(at, at + length)
      at += length
    } else throw new Error(`unsupported wire type ${wire}`)
    fields.set(key >> 3, [...(fields.get(key >> 3) ?? []), value])
  }
  return fields
}

// --- A signed-in or anonymous caller ---------------------------------------------------------------------------

export interface RpcReply {
  /** HTTP status and gRPC status, for example "200/0". */
  status: string
  ok: boolean
  message: Buffer
  bytes: number
  ms: number
}

export class Caller {
  private readonly cookies = new Map<string, string>()
  csrf = ''
  readonly target: Target
  readonly agent?: https.Agent

  // Fields are assigned by hand: Node runs this file by stripping types, which parameter properties do not survive.
  constructor(target: Target, agent?: https.Agent) {
    this.target = target
    this.agent = agent
  }

  private remember(reply: Reply) {
    for (const line of reply.headers['set-cookie'] ?? []) {
      const pair = line.split(';')[0] ?? ''
      const at = pair.indexOf('=')
      const name = pair.slice(0, at).trim()
      const value = pair.slice(at + 1)
      if (/max-age=0|expires=thu, 01 jan 1970/i.test(line) || value === '') this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
  }

  async request(path: string, init: Init = {}): Promise<Reply> {
    const headers = { ...init.headers }
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
    const reply = await send(this.target, path, { agent: this.agent, ...init, headers })
    this.remember(reply)
    return reply
  }

  /** Follows redirects inside the origin; returns the last reply and its path. */
  private async follow(path: string, init: Init = {}): Promise<[Reply, string]> {
    let reply = await this.request(path, init)
    for (let hops = 0; reply.status >= 300 && reply.status < 400; hops++) {
      if (hops > 10) throw new Error('too many redirects')
      const next = new URL(reply.headers.location ?? '', new URL(path, this.target.origin))
      if (next.host !== this.target.origin.host) throw new Error(`redirected off the origin: ${next.host}`)
      path = next.pathname + next.search
      reply = await this.request(path)
    }
    return [reply, path]
  }

  /** One unary gRPC-Web call. */
  async rpc(method: string, message: Uint8Array = new Uint8Array(), headers: Record<string, string> = {}): Promise<RpcReply> {
    const frame = Buffer.alloc(5 + message.length)
    frame.writeUInt32BE(message.length, 1)
    frame.set(message, 5)
    const reply = await this.request(`/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/grpc-web+proto',
        'X-Grpc-Web': '1',
        Origin: this.target.origin.origin,
        ...(this.csrf ? { 'x-vietstar-csrf': this.csrf } : {}),
        ...headers,
      },
      body: frame,
    })
    let data = Buffer.alloc(0)
    let grpc = reply.headers['grpc-status']?.toString()
    for (let at = 0; at + 5 <= reply.body.length; ) {
      const length = reply.body.readUInt32BE(at + 1)
      const payload = reply.body.subarray(at + 5, at + 5 + length)
      if ((reply.body[at] ?? 0) & 0x80) grpc ??= /grpc-status:\s*(\d+)/.exec(payload.toString('latin1'))?.[1]
      else data = payload
      at += 5 + length
    }
    return { status: `${reply.status}/${grpc ?? 'none'}`, ok: reply.status === 200 && grpc === '0', message: data, bytes: reply.body.length, ms: reply.ms }
  }

  /**
   * Signs in through the BFF and Keycloak (the flow of infra/scripts/tests/session-client.ts). A temporary password
   * is replaced with the same value at Keycloak's update-password form. Then reads the CSRF token.
   */
  async signIn(username: string, password: string): Promise<void> {
    const form = (fields: Record<string, string>): Init => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: Buffer.from(new URLSearchParams(fields).toString()),
    })
    const action = (html: string, page: string) => {
      const match = /"(?:loginAction|loginResetCredentialsUrl|loginRestartFlowUrl)"\s*:\s*"([^"]+)"/.exec(html) ?? /<form[^>]*action="([^"]+)"/.exec(html)
      if (!match?.[1]) throw new Error(`no form on ${page}`)
      const url = new URL(match[1].replace(/&amp;/g, '&').replace(/\\u0026/g, '&').replace(/\\\//g, '/'), this.target.origin)
      return url.pathname + url.search
    }
    this.cookies.clear()
    this.csrf = ''
    let [page, path] = await this.follow('/api/auth/login?returnUrl=%2Fadmin')
    ;[page, path] = await this.follow(action(page.body.toString('utf8'), path), form({ username, password, credentialId: '' }))
    if (path.startsWith('/auth/')) {
      const html = page.body.toString('utf8')
      if (!/password-new|login-update-password/.test(html)) throw new Error(`sign-in stopped at ${path.split('?')[0]} (HTTP ${page.status})`)
      ;[page, path] = await this.follow(action(html, path), form({ 'password-new': password, 'password-confirm': password }))
      if (path.startsWith('/auth/')) throw new Error('the password update did not finish the sign-in')
    }
    const current = await this.rpc('vietstar.identity.v1.AuthService/GetCurrentUser')
    if (!current.ok) throw new Error(`GetCurrentUser answered ${current.status} after the sign-in`)
    this.csrf = (pbFields(current.message).get(3)?.[0] as Buffer | undefined)?.toString('utf8') ?? ''
  }
}
