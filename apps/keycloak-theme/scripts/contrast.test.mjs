// WCAG 2.1 AA text contrast of the token pairs the theme uses (node --test).
// jsdom cannot compute colors, so the unit tests skip axe's color-contrast rule;
// this checks the same requirement on the tokens themselves.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const css = readFileSync(new URL('../../../packages/design-tokens/generated/tokens.css', import.meta.url), 'utf8')
const tokens = Object.fromEntries([...css.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map(([, name, value]) => [name, value]))

function luminance(hex) {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(foreground, background) {
  const [a, b] = [luminance(tokens[foreground]), luminance(tokens[background])].sort((x, y) => y - x)
  return (a + 0.05) / (b + 0.05)
}

// [text, background]: every text color the stylesheet puts on a surface.
const textPairs = [
  ['foreground', 'surface'],
  ['foreground', 'background'],
  ['foreground', 'surface-subtle'],
  ['muted', 'surface'],
  ['muted', 'surface-subtle'],
  ['muted', 'background'],
  ['faint', 'surface'],
  ['primary', 'surface'],
  ['primary', 'primary-container'],
  ['on-primary', 'primary'],
  ['on-primary', 'primary-hover'],
  ['on-primary-container', 'primary-container'],
  ['error', 'surface'],
  ['on-error-container', 'error-container'],
  ['on-warning-container', 'warning-container'],
  ['on-info-container', 'info-container'],
  ['on-success-container', 'success-container'],
]

test('tokens are parsed from the shared design tokens', () => {
  assert.equal(tokens.primary, '#1a4d00')
  assert.equal(tokens.foreground, '#24282b')
})

for (const [text, background] of textPairs) {
  test(`${text} on ${background} meets 4.5:1`, () => {
    assert.ok(tokens[text] && tokens[background], 'token exists')
    const ratio = contrast(text, background)
    assert.ok(ratio >= 4.5, `${text} ${tokens[text]} on ${background} ${tokens[background]}: ${ratio.toFixed(2)}:1`)
  })
}
