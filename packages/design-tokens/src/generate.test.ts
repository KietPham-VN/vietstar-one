// The committed outputs must be exactly what the generator produces from tokens.json.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { packageRoot, readTokens, renderAll, TAG_ROLES } from './generate.ts'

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
    assert.equal(tokens.color['primary'], '#1a4d00')
    assert.equal(tokens.color['foreground'], '#24282b')
    assert.equal(tokens.color['faint'], '#71777d')
    assert.equal(tokens.color['border-strong'], '#b0b7bd')
    assert.equal(tokens.color['border'], '#e2e5e7')
    assert.equal(tokens.color['background'], '#f5f6f7')
    assert.equal(tokens.color['surface'], '#ffffff')
  })

  // The browser check of the open panel (e2e/catalog.spec.ts) proves that the panel uses this variable.
  it('keeps the chosen hour of the time panel readable (4.5:1): NG-ZORRO would derive a mid gray from the dark primary', () => {
    const less = renderAll(tokens)['generated/ng-zorro.less'] ?? ''
    const chosen = /^@calendar-item-active-bg: (#[0-9a-f]{6});$/m.exec(less)?.[1]
    assert.ok(chosen, 'the panel takes its color from a token')
    assert.ok(contrast(tokens.color['foreground'] ?? '', chosen) >= 4.5)
  })

  it('gives every tag colour a WCAG AA container pair (4.5:1 for 12 px text)', () => {
    for (const [role] of TAG_ROLES) {
      const text = tokens.color[`on-${role}-container`]
      const background = tokens.color[`${role}-container`]
      assert.ok(text && background, `${role} needs a container pair`)
      const ratio = contrast(text, background)
      assert.ok(ratio >= 4.5, `${role} tags: ${ratio.toFixed(2)}:1`)
    }
  })
})

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const channel = Number.parseInt(hex.slice(i, i + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (light + 0.05) / (dark + 0.05)
}
