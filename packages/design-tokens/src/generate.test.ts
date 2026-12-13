// The committed outputs must be exactly what the generator produces from tokens.json.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { packageRoot, readTokens, renderAll } from './generate.ts'

describe('design tokens', () => {
  const tokens = readTokens()

  for (const [file, expected] of Object.entries(renderAll(tokens))) {
    it(`${file} is in sync with tokens.json`, () => {
      const actual = readFileSync(join(packageRoot, file), 'utf8').replace(/\r\n/g, '\n')
      assert.equal(actual, expected, `${file} is stale: run \`bun run --filter @vietstar/design-tokens generate\``)
    })
  }

  it('keeps every radius at 8 px or less (DESIGN.md)', () => {
    for (const [name, value] of Object.entries(tokens.radius)) {
      assert.ok(Number.parseFloat(value) <= 8, `radius ${name} is ${value}`)
    }
  })

  it('uses flat colors only: no gradients', () => {
    for (const [name, value] of Object.entries(tokens.color)) {
      assert.doesNotMatch(value, /gradient/i, `color ${name}`)
    }
  })

  it('keeps the brand colors of the owner decision', () => {
    assert.equal(tokens.color['primary'], '#183d32')
    assert.equal(tokens.color['foreground'], '#24282b')
    assert.equal(tokens.color['faint'], '#71777d')
    assert.equal(tokens.color['border-strong'], '#b0b7bd')
    assert.equal(tokens.color['border'], '#e2e5e7')
    assert.equal(tokens.color['background'], '#f5f6f7')
    assert.equal(tokens.color['surface'], '#ffffff')
  })
})
