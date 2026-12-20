// The module preload hints of the sign-in page (node --test).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { preloadFiles, withPreloads } from './preload.mjs'

const metafile = {
  outputs: {
    'main.js': {
      entryPoint: 'src/main.ts',
      imports: [
        { path: 'page.js', kind: 'dynamic-import' },
        { path: 'other.js', kind: 'dynamic-import' },
      ],
    },
    'page.js': {
      entryPoint: 'src/page.ts',
      imports: [
        { path: 'shared.js', kind: 'import-statement' },
        { path: 'main.js', kind: 'import-statement' },
        { path: 'lazy.js', kind: 'dynamic-import' },
      ],
    },
    'shared.js': { imports: [{ path: 'deep.js', kind: 'import-statement' }] },
    'deep.js': { imports: [{ path: 'shared.js', kind: 'import-statement' }] },
    'lazy.js': { entryPoint: 'src/lazy.ts', imports: [{ path: 'shared.js', kind: 'import-statement' }] },
    'other.js': { entryPoint: 'src/other.ts', imports: [] },
  },
}

test('preloads each named module with its static imports, once, without the entry', () => {
  assert.deepEqual(preloadFiles(metafile, 'main.js', ['src/page.ts', 'src/lazy.ts']), ['page.js', 'shared.js', 'deep.js', 'lazy.js'])
})

test('leaves out chunks that only a dynamic import reaches', () => {
  assert.deepEqual(preloadFiles(metafile, 'main.js', ['src/page.ts']), ['page.js', 'shared.js', 'deep.js'])
})

test('fails when a named module has no chunk of its own', () => {
  assert.throws(() => preloadFiles(metafile, 'main.js', ['src/renamed.ts']), /no chunk starts at src\/renamed\.ts/)
})

test('adds the links at the end of the head', () => {
  assert.equal(
    withPreloads('<head><title>x</title></head><body></body>', ['a.js', 'b.js']),
    '<head><title>x</title><link rel="modulepreload" href="a.js"><link rel="modulepreload" href="b.js"></head><body></body>',
  )
})

test('fails on a document without a head', () => {
  assert.throws(() => withPreloads('<body></body>', ['a.js']), /no <\/head>/)
})
