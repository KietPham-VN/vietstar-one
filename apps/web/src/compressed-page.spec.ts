import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { forClient, matches, withGzip, withoutBodyHeaders } from './compressed-page'
import type { RenderedPage } from './page-cache'

const encode = (text: string) => new TextEncoder().encode(text)
const html = `<!doctype html><title>Máy pha cà phê</title>${'<p>Vietstar</p>'.repeat(200)}`
const page = (body: string, type = 'text/html; charset=utf-8'): RenderedPage => ({
  status: 200,
  headers: [['Content-Type', type]],
  body: encode(body),
})
const header = (headers: RenderedPage['headers'], name: string) => headers.find(([key]) => key === name)?.[1]

describe('withGzip', () => {
  it('adds a gzip copy of an HTML page and marks it as varying', async () => {
    const compressed = await withGzip(page(html))

    expect(gunzipSync(compressed.gzip ?? new Uint8Array()).toString('utf8')).toBe(html)
    expect(compressed.gzip?.byteLength).toBeLessThan(compressed.body.byteLength / 4)
    expect(header(compressed.headers, 'Vary')).toBe('Accept-Encoding')
    expect(new TextDecoder().decode(compressed.body)).toBe(html)
  })

  it('leaves small pages uncompressed and other content alone', async () => {
    const small = page('<p>ok</p>')
    const data = page(html, 'application/json')

    expect((await withGzip(small)).gzip).toBeUndefined()
    expect((await withGzip(small)).headers).toBe(small.headers)
    expect(await withGzip(data)).toBe(data)
  })

  it('gives a found page a validator of its body', async () => {
    const first = await withGzip(page(html))
    const same = await withGzip(page(html))
    const other = await withGzip(page(`${html}<p>new</p>`))
    const missing = await withGzip({ ...page(html), status: 404 })

    expect(first.etag).toMatch(/^[\w-]{22}$/)
    expect(same.etag).toBe(first.etag)
    expect(other.etag).not.toBe(first.etag)
    expect(missing.etag).toBeUndefined()
    expect((await withGzip(page('<p>ok</p>'))).etag).toBeDefined()
  })
})

describe('forClient', () => {
  it('sends the gzip copy to a client that accepts gzip', async () => {
    const compressed = await withGzip(page(html))
    const sent = forClient(compressed, 'gzip, deflate, br, zstd')

    expect(sent.body).toBe(compressed.gzip)
    expect(header(sent.headers, 'Content-Encoding')).toBe('gzip')
    expect(header(sent.headers, 'Vary')).toBe('Accept-Encoding')
  })

  it('sends the page as it is to every other client, still varying', async () => {
    const compressed = await withGzip(page(html))

    for (const acceptEncoding of ['identity', 'br', 'gzip;q=0', undefined]) {
      const sent = forClient(compressed, acceptEncoding)
      expect(sent.body).toBe(compressed.body)
      expect(header(sent.headers, 'Content-Encoding')).toBeUndefined()
      expect(header(sent.headers, 'Vary')).toBe('Accept-Encoding')
    }
  })

  it('sends a page without a copy as it is', () => {
    const plain = page('<p>ok</p>')

    expect(forClient(plain, 'gzip')).toEqual({ headers: plain.headers, body: plain.body, etag: undefined })
  })

  it('names each form with its own strong validator', async () => {
    const compressed = await withGzip(page(html))
    const plain = forClient(compressed, 'identity')
    const gzip = forClient(compressed, 'gzip')

    expect(plain.etag).toBe(`"${compressed.etag}"`)
    expect(gzip.etag).toBe(`"${compressed.etag}.gz"`)
    expect(header(plain.headers, 'ETag')).toBe(plain.etag)
    expect(header(gzip.headers, 'ETag')).toBe(gzip.etag)
  })
})

describe('matches', () => {
  it('compares validators weakly, one of several, and the wildcard', () => {
    expect(matches('"abc"', '"abc"')).toBe(true)
    expect(matches('W/"abc"', '"abc"')).toBe(true)
    expect(matches('"x", "abc" , "y"', '"abc"')).toBe(true)
    expect(matches('*', '"abc"')).toBe(true)
    expect(matches('"abc.gz"', '"abc"')).toBe(false)
    expect(matches('abc', '"abc"')).toBe(false)
    expect(matches(undefined, '"abc"')).toBe(false)
    expect(matches('', '"abc"')).toBe(false)
  })
})

describe('withoutBodyHeaders', () => {
  it('keeps what a 304 repeats', () => {
    const headers: RenderedPage['headers'] = [
      ['Content-Type', 'text/html'],
      ['content-encoding', 'gzip'],
      ['Content-Length', '10'],
      ['Cache-Control', 'no-cache'],
      ['ETag', '"abc"'],
      ['Vary', 'Accept-Encoding'],
    ]

    expect(withoutBodyHeaders(headers).map(([name]) => name)).toEqual(['Cache-Control', 'ETag', 'Vary'])
  })

  it('reads whole quoted tags from If-None-Match', () => {
    expect(matches('"a,*,b"', '"x"')).toBe(false)
    expect(matches('"a,b", W/"x"', '"x"')).toBe(true)
    expect(matches(' * ', '"x"')).toBe(true)
    expect(matches('"y", *', '"x"')).toBe(false)
    expect(matches(undefined, '"x"')).toBe(false)
  })
})
