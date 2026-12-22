// Synthetic inputs for the performance scripts.
import { randomBytes } from 'node:crypto'
import { deflateSync } from 'node:zlib'

/** A PNG the server accepts: `noisy` fills it with random pixels, so the file is about width x height x 3 bytes. */
export function png(width: number, height: number, noisy: boolean): Buffer {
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

/** A repeatable pseudo-random source (mulberry32), so two runs of a workload make the same choices. */
export function random(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
