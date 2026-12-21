import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { forClient, withGzip } from './compressed-page'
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

  it('leaves small pages and other content alone', async () => {
    const small = page('<p>ok</p>')
    const data = page(html, 'application/json')

    expect(await withGzip(small)).toBe(small)
    expect(await withGzip(data)).toBe(data)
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

    expect(forClient(plain, 'gzip')).toEqual({ headers: plain.headers, body: plain.body })
  })
})
