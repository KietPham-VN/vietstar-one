// Generates the design-token outputs from tokens.json:
//   generated/tokens.css     CSS custom properties (application and Keycloak theme)
//   generated/tailwind.css   Tailwind CSS 4 `@theme` mapping the properties to utilities
//   generated/ng-zorro.less  NG-ZORRO Less theme variables (the documented theming mechanism)
//
// Usage: node src/generate.ts          writes the files
//        node --test src/              checks that the committed files are in sync

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface TextStyle {
  size: string
  lineHeight: string
  letterSpacing?: string
  weight?: string
}

export interface Tokens {
  color: Record<string, string>
  font: { sans: string; mono: string }
  text: Record<string, TextStyle>
  radius: Record<string, string>
  shadow: Record<string, string>
  motion: Record<string, string>
  size: Record<string, string>
}

const HEADER = '/* Generated from packages/design-tokens/tokens.json by src/generate.ts. Do not edit. */\n'

export const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

export function readTokens(): Tokens {
  return JSON.parse(readFileSync(join(packageRoot, 'tokens.json'), 'utf8')) as Tokens
}

function token(tokens: Record<string, string>, key: string): string {
  const value = tokens[key]
  if (value === undefined) throw new Error(`design token "${key}" is missing`)
  return value
}

function px(value: string): number {
  const match = /^(\d+(?:\.\d+)?)px$/.exec(value)
  if (!match?.[1]) throw new Error(`expected a px value, got "${value}"`)
  return Number(match[1])
}

export function renderTokensCss(tokens: Tokens): string {
  const lines = [HEADER, ':root {', '  color-scheme: light;']
  for (const [name, value] of Object.entries(tokens.color)) lines.push(`  --${name}: ${value};`)
  lines.push(`  --font-sans: ${tokens.font.sans};`, `  --font-mono: ${tokens.font.mono};`)
  for (const [name, style] of Object.entries(tokens.text)) {
    lines.push(`  --text-${name}: ${style.size};`, `  --text-${name}--line-height: ${style.lineHeight};`)
    if (style.letterSpacing) lines.push(`  --text-${name}--letter-spacing: ${style.letterSpacing};`)
    if (style.weight) lines.push(`  --text-${name}--font-weight: ${style.weight};`)
  }
  for (const [name, value] of Object.entries(tokens.radius)) lines.push(`  --radius-${name}: ${value};`)
  for (const [name, value] of Object.entries(tokens.shadow)) lines.push(`  --shadow-${name}: ${value};`)
  for (const [name, value] of Object.entries(tokens.motion)) lines.push(`  --motion-${name}: ${value};`)
  for (const [name, value] of Object.entries(tokens.size)) lines.push(`  --size-${name}: ${value};`)
  lines.push('}', '')
  return lines.join('\n')
}

export function renderTailwindCss(tokens: Tokens): string {
  const lines = [
    HEADER,
    '/* Import after `tailwindcss` and tokens.css. Semantic utilities only (bg-surface, text-muted, border-border, ...). */',
    '@theme inline {',
  ]
  for (const name of Object.keys(tokens.color)) lines.push(`  --color-${name}: var(--${name});`)
  lines.push('}', '', '@theme {')
  lines.push(`  --font-sans: ${tokens.font.sans};`, `  --font-mono: ${tokens.font.mono};`)
  for (const [name, style] of Object.entries(tokens.text)) {
    lines.push(`  --text-${name}: ${style.size};`, `  --text-${name}--line-height: ${style.lineHeight};`)
    if (style.letterSpacing) lines.push(`  --text-${name}--letter-spacing: ${style.letterSpacing};`)
    if (style.weight) lines.push(`  --text-${name}--font-weight: ${style.weight};`)
  }
  lines.push('  /* Compact, engineered radii: 4-8 px only. */')
  for (const [name, value] of Object.entries(tokens.radius)) lines.push(`  --radius-${name}: ${value};`)
  lines.push('  /* Shadows only for transient overlays. */')
  for (const [name, value] of Object.entries(tokens.shadow)) lines.push(`  --shadow-${name}: ${value};`)
  lines.push(`  --ease-mechanical: ${token(tokens.motion, 'ease-mechanical')};`)
  for (const [name, value] of Object.entries(tokens.size)) lines.push(`  --spacing-${name}: ${value};`)
  lines.push('}', '')
  return lines.join('\n')
}

/**
 * NG-ZORRO's Less theme variables (ng-zorro-antd/style/themes/default.less),
 * set from the tokens. Import this file after the NG-ZORRO style entries.
 */
export function renderNgZorroLess(tokens: Tokens): string {
  const c = (key: string) => token(tokens.color, key)
  const s = (key: string) => token(tokens.size, key)
  const r = (key: string) => token(tokens.radius, key)
  const body = tokens.text['body-md']
  const small = tokens.text['body-sm']
  if (!body || !small) throw new Error('design tokens body-md and body-sm are required')
  const control = px(s('control'))
  const row = px(s('table-row'))
  const lineHeight = px(body.lineHeight)
  const variables: [string, string][] = [
    ['primary-color', c('primary')],
    ['link-color', c('primary')],
    ['link-hover-color', c('primary-hover')],
    ['link-active-color', c('primary-hover')],
    ['success-color', c('success')],
    ['warning-color', c('warning')],
    ['error-color', c('error')],
    ['info-color', c('info')],
    ['highlight-color', c('error')],
    ['processing-color', c('info')],
    ['text-color', c('foreground')],
    ['text-color-secondary', c('muted')],
    ['heading-color', c('foreground')],
    ['disabled-color', c('faint')],
    ['body-background', c('background')],
    ['component-background', c('surface')],
    ['background-color-light', c('surface-subtle')],
    ['background-color-base', c('surface-subtle')],
    ['item-hover-bg', c('surface-subtle')],
    ['border-color-base', c('border-strong')],
    ['border-color-split', c('border')],
    ['outline-color', c('ring')],
    ['font-family', tokens.font.sans],
    ['code-family', tokens.font.mono],
    ['font-size-base', body.size],
    ['font-size-sm', small.size],
    ['line-height-base', String(Math.round((lineHeight / px(body.size)) * 10000) / 10000)],
    ['border-radius-base', r('sm')],
    ['border-radius-sm', r('xs')],
    ['height-base', s('control')],
    ['height-sm', s('control-sm')],
    ['height-lg', `${control + 4}px`],
    ['box-shadow-base', token(tokens.shadow, 'overlay')],
    ['shadow-1-up', token(tokens.shadow, 'overlay')],
    ['shadow-1-down', token(tokens.shadow, 'overlay')],
    ['shadow-1-left', token(tokens.shadow, 'overlay')],
    ['shadow-1-right', token(tokens.shadow, 'overlay')],
    ['shadow-2', token(tokens.shadow, 'overlay')],
    ['animation-duration-slow', token(tokens.motion, 'duration-surface')],
    ['animation-duration-base', token(tokens.motion, 'duration-surface')],
    ['animation-duration-fast', token(tokens.motion, 'duration-state')],
    ['layout-body-background', c('background')],
    ['layout-header-background', c('surface')],
    ['layout-header-height', s('topbar')],
    ['layout-header-padding', '0 16px'],
    ['layout-sider-background', c('sidebar')],
    ['layout-trigger-background', c('sidebar-hover')],
    ['menu-dark-bg', c('sidebar')],
    ['menu-dark-inline-submenu-bg', c('sidebar')],
    ['menu-dark-color', c('sidebar-foreground')],
    ['menu-dark-highlight-color', c('sidebar-on-active')],
    ['menu-dark-item-active-bg', c('sidebar-active')],
    ['menu-dark-item-hover-bg', c('sidebar-hover')],
    ['table-header-bg', c('surface-subtle')],
    ['table-header-color', c('foreground')],
    ['table-header-sort-bg', c('surface-subtle')],
    ['table-row-hover-bg', c('surface-subtle')],
    ['table-border-color', c('border')],
    ['table-padding-vertical', `${(row - lineHeight) / 2}px`],
    ['table-padding-horizontal', '12px'],
    ['table-font-size', body.size],
    ['input-height-base', s('control')],
    ['input-border-color', c('border-strong')],
    ['input-placeholder-color', c('faint')],
    ['select-border-color', c('border-strong')],
    ['btn-height-base', s('control')],
    ['btn-height-sm', s('control-sm')],
    ['btn-font-weight', '500'],
    ['btn-shadow', 'none'],
    ['btn-primary-shadow', 'none'],
    ['btn-text-shadow', 'none'],
    ['btn-default-border', c('border-strong')],
    ['form-item-margin-bottom', '16px'],
    ['form-vertical-label-padding', '0 0 4px'],
    ['label-color', c('foreground')],
    ['modal-header-border-color-split', c('border')],
    ['modal-footer-border-color-split', c('border')],
    ['drawer-header-padding', '12px 16px'],
    ['tabs-card-head-background', c('surface-subtle')],
    ['tooltip-bg', c('foreground')],
    ['picker-basic-cell-active-with-range-color', c('primary-container')],
    ['alert-success-bg-color', c('success-container')],
    ['alert-success-border-color', c('success')],
    ['alert-info-bg-color', c('info-container')],
    ['alert-info-border-color', c('info')],
    ['alert-warning-bg-color', c('warning-container')],
    ['alert-warning-border-color', c('warning')],
    ['alert-error-bg-color', c('error-container')],
    ['alert-error-border-color', c('error')],
    ['skeleton-color', c('surface-subtle')],
    ['skeleton-to-color', c('border')],
  ]
  const lines = [
    HEADER.replace('/*', '//').replace(' */', ''),
    '// Set after the NG-ZORRO style imports: Less resolves variables lazily, so the last definition wins.',
  ]
  for (const [name, value] of variables) lines.push(`@${name}: ${value};`)
  lines.push(
    '',
    // NG-ZORRO derives status and preset tag colours from its own palettes, which miss WCAG AA against these
    // tokens; every tag colour the application uses takes an AA container pair instead (see generate.test.ts).
    '// Tags: the container pairs of the tokens (WCAG AA), not palettes derived by NG-ZORRO.',
  )
  // Written in the formatter's layout, so `oxfmt` leaves the generated file unchanged.
  for (const [role, classes] of TAG_ROLES) {
    lines.push(
      `${classes.map((name) => `.ant-tag-${name}`).join(',\n')} {`,
      `  color: ${c(`on-${role}-container`)};`,
      `  background: ${c(`${role}-container`)};`,
      `  border-color: ${c(role)};`,
      '}',
    )
  }
  lines.push('')
  return lines.join('\n')
}

/** Tag colours (`nzColor`) by token role: the status colours and the presets the application uses. */
export const TAG_ROLES: readonly (readonly [string, readonly string[]])[] = [
  ['success', ['success', 'green']],
  ['info', ['processing', 'blue']],
  ['warning', ['warning', 'orange', 'gold']],
  ['error', ['error', 'red']],
]

export function renderAll(tokens: Tokens): Record<string, string> {
  return {
    'generated/tokens.css': renderTokensCss(tokens),
    'generated/tailwind.css': renderTailwindCss(tokens),
    'generated/ng-zorro.less': renderNgZorroLess(tokens),
  }
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  for (const [file, content] of Object.entries(renderAll(readTokens()))) {
    writeFileSync(join(packageRoot, file), content)
    console.log(`wrote ${file}`)
  }
}
