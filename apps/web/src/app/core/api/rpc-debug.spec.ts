import { create } from '@bufbuild/protobuf'
import { FieldMaskSchema, StructSchema } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError, createClient, createRouterTransport, type Interceptor } from '@connectrpc/connect'
import { ProductService, UploadProductImageRequestSchema } from '@vietstar/api-client/catalog/products'
import { ProductCategory, ProductSummarySchema } from '@vietstar/api-client/catalog'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { SystemService } from '@vietstar/api-client/system'
import { describe, expect, it, vi } from 'vitest'
import { CSRF_HEADER } from './csrf'
import {
  createRpcDebugInterceptor,
  PAYLOAD_VALUE_ALLOWLIST,
  payloadView,
  type PayloadView,
  readRpcDebugMode,
  RPC_DEBUG_STORAGE_KEY,
  type RpcDebugMode,
} from './rpc-debug'
import { lazyInterceptor } from './transport'

const REQUEST_ID = '019b3a52-7c1e-7a10-9d3f-2b6c5e8f0a11'
const PHOTOGRAPH = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

interface Logged {
  failed: boolean
  line: string
  payload?: Record<string, PayloadView>
}

function setup(mode: RpcDebugMode, inner: Interceptor[] = []) {
  const logged: Logged[] = []
  let clock = 0
  const debug = createRpcDebugInterceptor({
    mode: () => mode,
    log: (failed, line, payload) => logged.push({ failed, line, payload }),
    now: () => (clock += 12.5),
  })
  const transport = createRouterTransport(
    (router) => {
      router.service(SystemService, {
        ping: (_req, ctx) => {
          ctx.responseHeader.set('x-request-id', REQUEST_ID)
          return { message: 'pong', version: '0.1.0' }
        },
      })
      router.service(PublicCatalogService, {
        getSiteContact: () => ({
          contact: { companyName: 'Vietstar', phone: '+84 28 1234 5678', email: 'sales@example.vn', address: '1 Lê Lợi', version: 3n },
        }),
        listPublishedProducts: () => ({
          products: Array.from({ length: 25 }, (_, index) => ({ slug: `may-${index}`, name: 'x'.repeat(250) })),
          nextPageToken: 'cursor-2',
        }),
      })
      router.service(AuthService, {
        getCurrentUser: () => ({
          user: { id: 'u-1', username: 'admin' },
          permissions: [{ code: 'catalog.products.read' }],
          csrfToken: 'csrf-1',
        }),
        logout: () => {
          throw new ConnectError('unauthenticated', Code.Unauthenticated, {
            'vietstar-error-code': 'unauthenticated',
            'x-request-id': REQUEST_ID,
          })
        },
      })
      router.service(ProductService, { uploadProductImage: (req) => ({ imageId: `image-${req.content.byteLength}` }) })
    },
    { transport: { interceptors: [debug, ...inner] } },
  )
  return {
    logged,
    system: createClient(SystemService, transport),
    site: createClient(PublicCatalogService, transport),
    auth: createClient(AuthService, transport),
    products: createClient(ProductService, transport),
  }
}

/** Everything the interceptor handed to the console, as one string. */
const text = (logged: Logged[]) => JSON.stringify(logged)

describe('call log modes', () => {
  it('off logs nothing and passes the call through', async () => {
    const { logged, system } = setup('off')
    await expect(system.ping({})).resolves.toMatchObject({ message: 'pong' })
    expect(logged).toEqual([])
  })

  it('metadata logs method, status, duration and the server request ID, and no payload', async () => {
    const { logged, system } = setup('metadata')
    await system.ping({})
    expect(logged).toEqual([{ failed: false, line: `[rpc] vietstar.system.v1.SystemService/Ping ok 12.5 ms id=${REQUEST_ID}` }])
  })

  it('a failure logs the status, the server error category and the request ID, and rethrows the same error', async () => {
    const fromWire: unknown[] = []
    const record: Interceptor = (next) => async (req) => {
      try {
        return await next(req)
      } catch (error) {
        fromWire.push(error)
        throw error
      }
    }
    const { logged, auth } = setup('metadata', [record])
    const thrown: unknown = await auth.logout({}).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(fromWire).toHaveLength(1)
    expect(thrown).toBe(fromWire[0])
    expect(thrown).toMatchObject({ code: Code.Unauthenticated })
    expect(logged).toEqual([
      {
        failed: true,
        line: `[rpc] vietstar.identity.v1.AuthService/Logout Unauthenticated 12.5 ms id=${REQUEST_ID} error=unauthenticated`,
      },
    ])
  })

  it('a diagnostic that throws changes neither a response nor an error', async () => {
    const broken = (options: Parameters<typeof createRpcDebugInterceptor>[0]) =>
      createRouterTransport(
        (router) => {
          router.service(SystemService, { ping: () => ({ message: 'pong' }) })
          router.service(AuthService, {
            logout: () => {
              throw new ConnectError('unauthenticated', Code.Unauthenticated)
            },
          })
        },
        { transport: { interceptors: [createRpcDebugInterceptor(options)] } },
      )
    const fail = () => {
      throw new Error('console unavailable')
    }
    for (const options of [{ mode: () => 'payload' as const, log: fail }, { mode: fail }, { mode: () => 'metadata' as const, now: fail }]) {
      const transport = broken(options)
      await expect(createClient(SystemService, transport).ping({})).resolves.toMatchObject({ message: 'pong' })
      await expect(createClient(AuthService, transport).logout({})).rejects.toMatchObject({ code: Code.Unauthenticated })
    }
  })

  it('never logs a request header, in any mode', async () => {
    for (const mode of ['metadata', 'payload'] as const) {
      const { logged, auth } = setup(mode)
      await auth.getCurrentUser({}, { headers: { [CSRF_HEADER]: 'csrf-header-value', cookie: 'session=abc' } })
      expect(text(logged)).not.toContain('csrf-header-value')
      expect(text(logged)).not.toContain('session=abc')
    }
  })
})

describe('payload mode', () => {
  it('shows the values of an allowlisted public method, except sensitive fields', async () => {
    const { logged, site } = setup('payload')
    await site.getSiteContact({})
    expect(logged[0]?.payload).toEqual({
      request: {},
      response: { contact: { companyName: 'Vietstar', phone: '<redacted>', email: '<redacted>', address: '<redacted>', version: '3' } },
    })
  })

  it('shows only the shape of every other method: no value, no token, no identity', async () => {
    const { logged, auth } = setup('payload')
    await auth.getCurrentUser({})
    expect(logged[0]?.payload).toEqual({
      request: {},
      response: { user: { id: '<string 3>', username: '<string 5>' }, permissions: [{ code: '<string 21>' }], csrfToken: '<redacted>' },
    })
    expect(text(logged)).not.toContain('csrf-1')
    expect(text(logged)).not.toContain('admin')
  })

  it('replaces bytes with their length before anything is serialized', async () => {
    const { logged, products } = setup('payload')
    await products.uploadProductImage({
      productId: 'p-1',
      expectedVersion: 4n,
      content: PHOTOGRAPH,
      altText: 'Mặt trước',
      idempotencyKey: 'key-1',
    })
    expect(logged[0]?.payload?.['request']).toEqual({
      productId: '<string 3>',
      expectedVersion: '<number>',
      content: '<bytes 8>',
      altText: '<string 9>',
      idempotencyKey: '<redacted>',
    })
    expect(text(logged)).not.toContain('key-1')
    // Even with values revealed, a bytes field is its length.
    const revealed = payloadView(UploadProductImageRequestSchema, create(UploadProductImageRequestSchema, { content: PHOTOGRAPH }), true)
    expect(revealed).toEqual({ content: '<bytes 8>' })
  })

  it('bounds long lists and long text, and redacts cursors', async () => {
    const { logged, site } = setup('payload')
    await site.listPublishedProducts({ pageToken: 'cursor-1', search: 'máy xay' })
    const payload = logged[0]?.payload as {
      request: Record<string, PayloadView>
      response: { products: PayloadView[]; nextPageToken: string }
    }
    expect(payload.request).toEqual({ pageToken: '<redacted>', search: 'máy xay' })
    expect(payload.response.nextPageToken).toBe('<redacted>')
    expect(payload.response.products).toHaveLength(21)
    expect(payload.response.products.at(-1)).toBe('… 5 more')
    expect((payload.response.products[0] as { name: string }).name).toBe(`${'x'.repeat(200)}… (250)`)
  })

  it('a failure shows the request only', async () => {
    const { logged, auth } = setup('payload')
    await expect(auth.logout({})).rejects.toThrow()
    expect(logged[0]?.payload).toEqual({ request: {} })
  })

  it('renders enums, numbers, booleans, scalar lists and maps by their schema', () => {
    const product = create(ProductSummarySchema, { name: 'Máy xay', category: ProductCategory.GRINDER, priceVnd: 45_000_000n })
    expect(payloadView(ProductSummarySchema, product, true)).toEqual({
      name: 'Máy xay',
      category: 'PRODUCT_CATEGORY_GRINDER',
      priceVnd: '45000000',
    })
    expect(payloadView(ProductSummarySchema, product, false)).toEqual({ name: '<string 7>', category: '<enum>', priceVnd: '<number>' })

    const mask = create(FieldMaskSchema, { paths: ['name', 'brand'] })
    expect(payloadView(FieldMaskSchema, mask, true)).toEqual({ paths: ['name', 'brand'] })
    expect(payloadView(FieldMaskSchema, mask, false)).toEqual({ paths: '<2 items>' })

    const struct = create(StructSchema, {
      fields: {
        active: { kind: { case: 'boolValue', value: true } },
        weight: { kind: { case: 'numberValue', value: 7.5 } },
      },
    })
    expect(payloadView(StructSchema, struct, true)).toEqual({ fields: { active: { boolValue: true }, weight: { numberValue: 7.5 } } })
    expect(payloadView(StructSchema, struct, false)).toEqual({ fields: '<2 entries>' })
  })

  it('allowlists public, unauthenticated reads only', () => {
    for (const method of PAYLOAD_VALUE_ALLOWLIST) {
      expect(method).toMatch(/^vietstar\.(system\.v1\.SystemService|catalog\.v1\.PublicCatalogService)\//)
    }
  })
})

describe('mode selection', () => {
  const storage = (value: string | null) => ({ getItem: (key: string) => (key === RPC_DEBUG_STORAGE_KEY ? value : null) })

  it('defaults to metadata, and reads off and payload from storage', () => {
    expect(readRpcDebugMode(storage(null))).toBe('metadata')
    expect(readRpcDebugMode(storage('everything'))).toBe('metadata')
    expect(readRpcDebugMode(storage(' OFF '))).toBe('off')
    expect(readRpcDebugMode(storage('payload'))).toBe('payload')
    expect(readRpcDebugMode()).toBe('metadata')
  })

  it('falls back to metadata when storage is blocked', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked')
      },
    }
    expect(readRpcDebugMode(blocked)).toBe('metadata')
  })

  it('writes to the console by default: info for a success, a warning for a failure', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    localStorage.setItem(RPC_DEBUG_STORAGE_KEY, 'payload')
    try {
      const transport = createRouterTransport(
        (router) => {
          router.service(SystemService, { ping: () => ({ message: 'pong' }) })
          router.service(AuthService, {
            logout: () => {
              throw new ConnectError('unauthenticated', Code.Unauthenticated)
            },
          })
        },
        { transport: { interceptors: [createRpcDebugInterceptor()] } },
      )
      await createClient(SystemService, transport).ping({})
      await expect(createClient(AuthService, transport).logout({})).rejects.toThrow()
      expect(info).toHaveBeenCalledWith(expect.stringMatching(/^\[rpc\] vietstar\.system\.v1\.SystemService\/Ping ok [\d.]+ ms id=-$/), {
        request: {},
        response: { message: 'pong' },
      })
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('AuthService/Logout Unauthenticated'), { request: {} })

      localStorage.setItem(RPC_DEBUG_STORAGE_KEY, 'metadata')
      await createClient(SystemService, transport).ping({})
      expect(info).toHaveBeenLastCalledWith(expect.stringContaining('SystemService/Ping ok'))
    } finally {
      localStorage.removeItem(RPC_DEBUG_STORAGE_KEY)
      info.mockRestore()
      warn.mockRestore()
    }
  })
})

describe('lazyInterceptor', () => {
  const pingTransport = (interceptor: Interceptor) =>
    createRouterTransport((router) => router.service(SystemService, { ping: () => ({ message: 'pong' }) }), {
      transport: { interceptors: [interceptor] },
    })

  /** An interceptor that records the methods it saw. */
  function recording() {
    const seen: string[] = []
    const inner: Interceptor = (next) => async (req) => {
      seen.push(req.method.name)
      return next(req)
    }
    return { seen, inner }
  }

  it('loads its interceptor once, on the first call, and calls made meanwhile wait for it', async () => {
    const { seen, inner } = recording()
    const load = vi.fn(() => Promise.resolve(inner))
    const transport = pingTransport(lazyInterceptor(load))
    expect(load).not.toHaveBeenCalled()
    const system = createClient(SystemService, transport)
    await Promise.all([system.ping({}), system.ping({})])
    await system.ping({})
    expect(load).toHaveBeenCalledTimes(1)
    expect(seen).toEqual(['Ping', 'Ping', 'Ping'])
  })

  it('a load that fails does not fail the call, and the next call loads again', async () => {
    const { seen, inner } = recording()
    const load = vi.fn<() => Promise<Interceptor>>().mockRejectedValueOnce(new Error('chunk missing')).mockResolvedValue(inner)
    const system = createClient(SystemService, pingTransport(lazyInterceptor(load)))
    await expect(system.ping({})).resolves.toMatchObject({ message: 'pong' })
    expect(seen).toEqual([])
    await expect(system.ping({})).resolves.toMatchObject({ message: 'pong' })
    expect(load).toHaveBeenCalledTimes(2)
    expect(seen).toEqual(['Ping'])
  })

  it('a call cancelled while the interceptor loads ends at once, and the load stays shared', async () => {
    let finish!: (interceptor: Interceptor) => void
    const load = vi.fn(() => new Promise<Interceptor>((resolve) => (finish = resolve)))
    const system = createClient(SystemService, pingTransport(lazyInterceptor(load)))

    const abort = new AbortController()
    const cancelled = system.ping({}, { signal: abort.signal })
    const waiting = system.ping({})
    abort.abort()
    await expect(cancelled).rejects.toMatchObject({ code: Code.Canceled })

    // Already aborted before the call: it never waits.
    await expect(system.ping({}, { signal: abort.signal })).rejects.toMatchObject({ code: Code.Canceled })

    finish((next) => next)
    await expect(waiting).resolves.toMatchObject({ message: 'pong' })
    expect(load).toHaveBeenCalledTimes(1)
  })
})
