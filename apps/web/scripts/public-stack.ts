// The built server-rendered website (dist/web/server/server.mjs) in front
// of the stub public-catalog backend: used by the SSR smoke test and, through
// e2e-public-stack.ts, by the public Playwright specs. Builds nothing.
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import type { StubBackend } from './ssr-stub-backend.ts'

const root = join(import.meta.dirname, '..')

export interface PublicStack {
  /** The rendering server, e.g. http://127.0.0.1:4321. */
  base: string
  backend: StubBackend
  /** Sends SIGTERM and waits for the renderer to exit; on Windows the signal always kills the process. */
  stop: () => Promise<{ code: number | null; milliseconds: number }>
}

/**
 * Node cannot load the API client's TypeScript enums directly, so the stub is
 * bundled first.
 */
async function loadStubBackend(): Promise<(trustedOrigin: string) => Promise<StubBackend>> {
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
  const loaded = (await import(pathToFileURL(stubFile).href)) as { startStubBackend: (trustedOrigin: string) => Promise<StubBackend> }
  return loaded.startStubBackend
}

async function waitForServer(url: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited with ${String(child.exitCode)}`)
    try {
      await fetch(url, { signal: AbortSignal.timeout(1_000) })
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }
  throw new Error('server did not start')
}

export async function startPublicStack(options: {
  port: number
  publicUrl: string
  /** Settings of the renderer beside those of the stack. */
  env?: Record<string, string>
}): Promise<PublicStack> {
  const startStubBackend = await loadStubBackend()
  const backend = await startStubBackend(new URL(options.publicUrl).origin)
  const server = spawn(process.execPath, [join(root, 'dist', 'web', 'server', 'server.mjs')], {
    env: {
      ...process.env,
      ...options.env,
      PORT: String(options.port),
      VIETSTAR_API_INTERNAL_URL: backend.url,
      VIETSTAR_PUBLIC_URL: options.publicUrl,
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  const base = `http://127.0.0.1:${String(options.port)}`
  try {
    await waitForServer(base, server)
  } catch (error) {
    server.kill()
    await backend.close()
    throw error
  }
  return {
    base,
    backend,
    stop: async () => {
      const exited = new Promise<number | null>((resolve) =>
        server.once('exit', (code) => {
          resolve(code)
        }),
      )
      const started = Date.now()
      server.kill('SIGTERM')
      const code = await exited
      await backend.close()
      return { code, milliseconds: Date.now() - started }
    },
  }
}

/**
 * A same-origin front like the production reverse proxy: gRPC-Web calls
 * (`/vietstar.<package>.<Service>/<Method>`) go to the API, everything else to
 * the rendering server.
 */
export async function startFrontProxy(port: number, site: string, api: string): Promise<Server> {
  const apiOrigin = new URL(api).origin
  const siteOrigin = new URL(site).origin
  const proxy = createServer((req, res) => {
    // Only the path and query come from the request: an absolute request target (`http://elsewhere/`) or `//host`
    // stays on the chosen upstream instead of replacing its host.
    const path = req.url?.startsWith('/') ? req.url : '/'
    const origin = path.startsWith('/vietstar.') ? apiOrigin : siteOrigin
    const target = new URL(`${origin}${path}`)
    if (target.origin !== origin) {
      res.writeHead(400).end()
      return
    }
    const upstream = request(target, { method: req.method, headers: { ...req.headers, host: target.host } }, (response) => {
      res.writeHead(response.statusCode ?? 502, response.headers)
      response.pipe(res)
    })
    upstream.on('error', () => {
      res.writeHead(502).end()
    })
    req.pipe(upstream)
  })
  await new Promise<void>((resolve) => proxy.listen(port, '127.0.0.1', resolve))
  return proxy
}
