// Writes a Brotli (`.br`) and a gzip (`.gz`) copy beside every text file of the browser build (run after
// `bun run build`). The renderer sends the copy the browser accepts (src/precompressed.ts), so the scripts and the
// stylesheet are compressed once, at the highest level, instead of by the edge proxy on every request.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'

const TEXT = /\.(?:js|css|svg|txt|json|webmanifest)$/
// Below this a copy saves less than its headers cost; the edge uses the same floor.
const MINIMUM_BYTES = 1024

const browser = join(import.meta.dirname, '..', 'dist', 'web', 'browser')
let files = 0
let before = 0
let brotli = 0
for (const name of readdirSync(browser, { recursive: true, encoding: 'utf8' })) {
  const file = join(browser, name)
  if (!TEXT.test(name) || !statSync(file).isFile()) continue
  const content = readFileSync(file)
  if (content.length < MINIMUM_BYTES) continue
  const br = brotliCompressSync(content, {
    params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY, [constants.BROTLI_PARAM_SIZE_HINT]: content.length },
  })
  writeFileSync(`${file}.br`, br)
  writeFileSync(`${file}.gz`, gzipSync(content, { level: constants.Z_BEST_COMPRESSION }))
  files++
  before += content.length
  brotli += br.length
}
if (files === 0) {
  console.error(`No text file to compress in ${browser}: run the production build first.`)
  process.exit(1)
}
console.log(`precompress: ${files} files, ${before} bytes, ${brotli} bytes as Brotli`)
