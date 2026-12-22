import express from 'express'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { accepts, precompressed } from './precompressed'

describe('accepts', () => {
  it('reads the codings a browser lists', () => {
    expect(accepts('gzip, deflate, br, zstd', 'br')).toBe(true)
    expect(accepts('gzip, deflate', 'br')).toBe(false)
    expect(accepts('GZIP;q=0.5', 'gzip')).toBe(true)
  })

  it('respects a refusal and the wildcard', () => {
    expect(accepts('br;q=0, gzip', 'br')).toBe(false)
    expect(accepts('*', 'br')).toBe(true)
    expect(accepts('*;q=0', 'br')).toBe(false)
    expect(accepts('identity', 'gzip')).toBe(false)
    expect(accepts(undefined, 'gzip')).toBe(false)
  })
})

describe('precompressed', () => {
  const root = mkdtempSync(join(tmpdir(), 'vietstar-precompressed-'))
  let base = ''
  let server: Server | undefined

  beforeAll(async () => {
    writeFileSync(join(root, 'main-ABCDEFGH.js'), 'plain script')
    writeFileSync(join(root, 'main-ABCDEFGH.js.br'), brotliCompressSync('brotli script'))
    writeFileSync(join(root, 'main-ABCDEFGH.js.gz'), gzipSync('gzip script'))
    writeFileSync(join(root, 'small-ABCDEFGH.js'), 'small')
    writeFileSync(join(root, 'photo.webp'), 'image')
    const app = express()
    app.disable('x-powered-by')
    app.use(precompressed(root))
    app.use(express.static(root))
    const listening = app.listen(0, '127.0.0.1')
    await new Promise((resolve) => listening.once('listening', resolve))
    base = `http://127.0.0.1:${(listening.address() as AddressInfo).port}`
    server = listening
  })

  afterAll(() => {
    server?.close()
    rmSync(root, { recursive: true, force: true })
  })

  // fetch decodes the body: each copy holds its own text, so the text shows which file was sent.
  async function get(path: string, acceptEncoding: string) {
    const response = await fetch(`${base}${path}`, { headers: { 'Accept-Encoding': acceptEncoding } })
    return {
      encoding: response.headers.get('content-encoding'),
      type: response.headers.get('content-type'),
      vary: response.headers.get('vary'),
      body: Buffer.from(await response.arrayBuffer()).toString('utf8'),
    }
  }

  it('sends Brotli to a browser that accepts it, with the script content type', async () => {
    const answer = await get('/main-ABCDEFGH.js?v=1', 'gzip, deflate, br, zstd')

    expect(answer).toEqual({ encoding: 'br', type: 'text/javascript; charset=utf-8', vary: 'Accept-Encoding', body: 'brotli script' })
  })

  it('falls back to gzip, then to the plain file, and always varies', async () => {
    expect(await get('/main-ABCDEFGH.js', 'gzip, deflate')).toMatchObject({
      encoding: 'gzip',
      vary: 'Accept-Encoding',
      body: 'gzip script',
    })
    expect(await get('/main-ABCDEFGH.js', 'identity')).toMatchObject({ encoding: null, vary: 'Accept-Encoding', body: 'plain script' })
    expect(await get('/main-ABCDEFGH.js', 'br;q=0, gzip;q=0')).toMatchObject({ encoding: null, body: 'plain script' })
  })

  it('leaves files without copies and other types alone', async () => {
    expect(await get('/small-ABCDEFGH.js', 'br')).toMatchObject({ encoding: null, vary: null, body: 'small' })
    expect(await get('/photo.webp', 'br')).toMatchObject({ encoding: null, vary: null, body: 'image' })
  })
})
