import { PageCache, type RenderedPage } from './page-cache'

function page(text: string, status = 200): RenderedPage {
  return { status, headers: [['content-type', 'text/html']], body: new TextEncoder().encode(text) }
}

/** A render callback that answers `text` and counts its calls. */
function renderer(text = 'x', status = 200) {
  return vi.fn(() => Promise.resolve(page(text, status)))
}

function textOf(rendered: RenderedPage | undefined): string {
  if (!rendered) throw new Error('no page')
  return new TextDecoder().decode(rendered.body)
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return {
    promise,
    resolve: (value: T) => {
      resolve(value)
    },
  }
}

describe('PageCache', () => {
  let clock = 0
  let revision = 'r1'
  const options = () => ({ now: () => clock, revision: () => Promise.resolve(revision) })

  beforeEach(() => {
    clock = 0
    revision = 'r1'
  })

  it('renders once per address and revision', async () => {
    const cache = new PageCache(options())
    let renders = 0
    const render = () => Promise.resolve(page(`render ${++renders}`))

    expect(textOf(await cache.page('/', clock++, render))).toBe('render 1')
    expect(textOf(await cache.page('/', clock++, render))).toBe('render 1')
    await cache.page('/products', clock++, render)
    expect(renders).toBe(2)

    // A catalog change is a new revision: the next request renders again.
    revision = 'r2'
    expect(textOf(await cache.page('/', clock++, render))).toBe('render 3')
  })

  it('reads the revision after the request arrived, sharing reads between waiting requests', async () => {
    const reads = [deferred<string>(), deferred<string>()]
    let call = 0
    const cache = new PageCache({
      now: () => clock,
      revision: () => {
        const read = reads[call++]
        if (!read) throw new Error('unexpected read')
        return read.promise
      },
    })
    const render = renderer()

    clock = 1
    const first = cache.page('/', 1, render) // starts read 1 at t=1
    clock = 2
    const second = cache.page('/', 2, render) // arrived after read 1 started: waits for read 2
    const third = cache.page('/', 2, render)
    expect(call).toBe(1)
    reads[0]?.resolve('r1')
    await first
    expect(call).toBe(2)
    reads[1]?.resolve('r2')
    await Promise.all([second, third])
    // r1 for the first request; one shared render for the two that waited for r2.
    expect(render).toHaveBeenCalledTimes(2)
  })

  it('shares one render between concurrent requests for the same address', async () => {
    const cache = new PageCache(options())
    const rendered = deferred<RenderedPage>()
    const render = vi.fn(() => rendered.promise)
    const requests = [cache.page('/', 0, render), cache.page('/', 0, render)]
    await new Promise((r) => setTimeout(r, 0))
    rendered.resolve(page('once'))
    const [a, b] = await Promise.all(requests)
    expect(a).toBe(b)
    expect(render).toHaveBeenCalledTimes(1)
  })

  it('never caches without a revision, errors or non-pages', async () => {
    const render = renderer()
    const unknown = new PageCache({ now: () => clock, revision: () => Promise.resolve(undefined) })
    await unknown.page('/', 0, render)
    await unknown.page('/', 0, render)
    expect(render).toHaveBeenCalledTimes(2)

    const failing = new PageCache({ now: () => clock, revision: () => Promise.reject(new Error('down')) })
    await failing.page('/', 0, render)
    expect(failing.size).toBe(0)

    const cached = new PageCache(options())
    await cached.page('/down', 0, renderer('unavailable', 503))
    await cached.page('/next', 0, () => Promise.resolve(undefined))
    await cached.page('/missing', 0, renderer('not found', 404))
    expect(cached.size).toBe(1)
  })

  it('shares one render between concurrent requests when the revision cannot be read', async () => {
    const cache = new PageCache({ now: () => clock, revision: () => Promise.resolve(undefined) })
    const pending = deferred<RenderedPage | undefined>()
    const render = vi.fn(() => pending.promise)

    const first = cache.page('/', 0, render)
    const second = cache.page('/', 0, render)
    const other = cache.page('/products', 0, renderer('other'))
    await other
    pending.resolve(page('page'))

    expect(await first).toBe(await second)
    expect(render).toHaveBeenCalledTimes(1)
    expect(cache.size).toBe(0)
  })

  it('bounds entries by count, bytes and age', async () => {
    const cache = new PageCache({ ...options(), maxEntries: 2, maxBytes: 10, maxAgeMs: 100 })
    const render = renderer('12345')
    await cache.page('/a', 0, render)
    await cache.page('/b', 0, render)
    await cache.page('/a', 0, render) // /a is now the most recent
    await cache.page('/c', 0, render) // evicts /b
    expect(render).toHaveBeenCalledTimes(3)
    await cache.page('/a', 0, render)
    expect(render).toHaveBeenCalledTimes(3)
    await cache.page('/b', 0, render)
    expect(render).toHaveBeenCalledTimes(4)

    await cache.page('/big', 0, renderer('x'.repeat(11)))
    expect(cache.size).toBe(2)

    clock = 500
    await cache.page('/b', clock, render)
    expect(render).toHaveBeenCalledTimes(5)
  })

  it("counts a page's compressed copy in its bytes", async () => {
    const cache = new PageCache({ ...options(), maxBytes: 10 })
    const withCopy = (): Promise<RenderedPage> => Promise.resolve({ ...page('123456'), gzip: new Uint8Array(new ArrayBuffer(3)) })

    await cache.page('/a', 0, withCopy)
    expect(cache.size).toBe(1)
    // 9 bytes held, 9 more arrive: the first page goes.
    await cache.page('/b', 0, withCopy)
    expect(cache.size).toBe(1)
    // 6 + 5 bytes exceed the bound on their own: not kept, and nothing is evicted for it.
    await cache.page('/c', 0, () => Promise.resolve({ ...page('123456'), gzip: new Uint8Array(new ArrayBuffer(5)) }))
    expect(cache.size).toBe(1)
  })
})
