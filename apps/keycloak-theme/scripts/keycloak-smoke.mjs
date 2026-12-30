// Checks the theme in the running preview Keycloak (task theme:preview) with headless
// Chromium and writes desktop and mobile screenshots to docs/screenshots/.
//
//   node scripts/keycloak-smoke.mjs
//
// Asserts Vietnamese text and the Keycloak ids/field names on the real server-rendered
// pages, runs axe (WCAG 2.1 AA, contrast included) in the browser, and fails on any
// request to a host other than the loopback preview or on a console error.
import { chromium } from '@playwright/test'
import { readFileSync, statSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BASE_URL, REALM, loginUrl, readCredentials } from './preview.mjs'

const projectDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const screenshotDir = join(projectDir, 'docs', 'screenshots')
const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')
const maxScreenshotBytes = 300 * 1024
const englishLeaks = [
  'Sign in',
  'Username',
  'Password',
  'Forgot',
  'Invalid',
  'Back to',
  'Submit',
  'Remember me',
  'Account is disabled',
  'Update password',
]

const viewports = {
  desktop: { width: 1280, height: 800 },
  mobile: { width: 390, height: 844 },
}

const credentials = readCredentials()
const failures = []
const results = []
const check = (condition, message) => {
  if (!condition) failures.push(message)
}

async function serverRenderedCheck() {
  const response = await fetch(loginUrl())
  check(response.status === 200, `login page HTTP ${response.status}`)
  const html = await response.text()
  check(html.includes('<html lang="vi"'), 'server HTML is lang="vi"')
  check(html.includes('themeName = "vietstar"'), 'server HTML is the vietstar theme')
  check(/"currentLanguageTag": "vi"/.test(html), 'Keycloak resolved the locale to vi')
  check(
    !/https?:\/\/(?!127\.0\.0\.1|localhost)[a-z0-9.-]+\.[a-z]{2,}\/[^"']*\.(css|js|woff2?)/i.test(html),
    'no remote stylesheet, script or font in the HTML',
  )
  results.push('server-rendered login HTML: lang=vi, theme vietstar, locale vi')
}

async function runAxe(page, name) {
  await page.addScriptTag({ content: axeSource })
  const violations = await page.evaluate(async () => {
    const result = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } })
    return result.violations.map((violation) => `${violation.id} (${violation.nodes.length})`)
  })
  check(violations.length === 0, `${name}: axe violations ${violations.join(', ')}`)
}

async function assertNoEnglish(page, name) {
  const text = await page.locator('body').innerText()
  const leaked = englishLeaks.filter((phrase) => text.includes(phrase))
  check(leaked.length === 0, `${name}: English text visible: ${leaked.join(', ')}`)
}

/** Every page that asks for a credential says whose it is, and leads back to the website. */
async function assertBrand(page, name) {
  check((await page.locator('.vs-brand__name').innerText()).trim() === 'Vietstar One', `${name}: brand name`)
  check(await page.locator('.vs-brand__logo').isVisible(), `${name}: brand logo`)
  check((await page.locator('.vs-home').getAttribute('href')) === '/', `${name}: link to the website`)
}

async function screenshot(page, name, viewport) {
  const path = join(screenshotDir, `${name}-${viewport}.png`)
  await page.screenshot({ path, scale: 'css', animations: 'disabled' })
  const bytes = statSync(path).size
  check(bytes < maxScreenshotBytes, `${name}-${viewport}.png is ${bytes} bytes (limit ${maxScreenshotBytes})`)
  results.push(`screenshot docs/screenshots/${name}-${viewport}.png (${Math.round(bytes / 1024)} KB)`)
}

async function signIn(page, username, password) {
  await page.fill('#username', username)
  await page.fill('#password', password)
  await page.click('#kc-login')
  await page.waitForLoadState('networkidle')
}

const scenarios = [
  {
    name: 'login',
    async run(page) {
      await page.locator('#kc-page-title').waitFor()
      check((await page.locator('#kc-page-title').innerText()).trim() === 'Đăng nhập', 'login: title Đăng nhập')
      check((await page.locator('label[for=username]').innerText()).trim() === 'Tên đăng nhập hoặc email', 'login: username label')
      check((await page.locator('label[for=password]').innerText()).trim() === 'Mật khẩu', 'login: password label')
      check((await page.locator('#username').getAttribute('name')) === 'username', 'login: #username name')
      check((await page.locator('#password').getAttribute('name')) === 'password', 'login: #password name')
      check((await page.locator('#kc-login').getAttribute('value')) === 'Đăng nhập', 'login: #kc-login value')
      const action = await page.locator('#kc-form-login').getAttribute('action')
      check(
        action?.startsWith(`${BASE_URL}/realms/${REALM}/login-actions/authenticate?session_code=`),
        'login: form posts to login-actions/authenticate',
      )
      check((await page.title()) === 'Đăng nhập | Vietstar One', `login: document title (${await page.title()})`)
      await page.keyboard.press('Tab')
      check(
        await page.evaluate(
          () =>
            document.activeElement?.id === 'password' ||
            document.activeElement?.id === 'username' ||
            document.activeElement?.tagName === 'A',
        ),
        'login: keyboard focus moves',
      )
    },
  },
  {
    name: 'login-invalid',
    async run(page) {
      await signIn(page, credentials.users.active.username, 'sai-mat-khau-thu-nghiem')
      check((await page.locator('#input-error').innerText()).trim() === 'Thông tin đăng nhập không đúng.', 'invalid: field error text')
      check((await page.locator('#username').getAttribute('aria-describedby')) === 'input-error', 'invalid: aria-describedby')
    },
  },
  {
    name: 'login-disabled',
    async run(page) {
      await signIn(page, credentials.users.disabled.username, credentials.users.disabled.password)
      const text = await page.locator('#kc-content, #kc-message').allInnerTexts()
      check(text.join(' ').includes('Tài khoản đã bị vô hiệu hoá'), `disabled: message (${text.join(' ').slice(0, 120)})`)
    },
  },
  {
    name: 'reset-password',
    async run(page) {
      await page.click('text=Quên mật khẩu?')
      await page.waitForLoadState('networkidle')
      check((await page.locator('#kc-page-title').innerText()).trim() === 'Quên mật khẩu', 'reset: title')
      check((await page.locator('#username').getAttribute('name')) === 'username', 'reset: username field')
      check((await page.locator('#kc-reset-password-form').count()) === 1, 'reset: form id')
    },
  },
  {
    name: 'update-password',
    async run(page) {
      await signIn(page, credentials.users.updatePassword.username, credentials.users.updatePassword.password)
      check((await page.locator('#kc-page-title').innerText()).trim() === 'Đặt mật khẩu mới', 'update-password: title')
      check((await page.locator('#password-new').getAttribute('name')) === 'password-new', 'update-password: password-new')
      check((await page.locator('#password-confirm').getAttribute('name')) === 'password-confirm', 'update-password: password-confirm')
    },
  },
]

await serverRenderedCheck()
mkdirSync(screenshotDir, { recursive: true })
const browser = await chromium.launch()
try {
  for (const [viewportName, viewport] of Object.entries(viewports)) {
    for (const scenario of scenarios) {
      const context = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: 'en-US', colorScheme: 'dark' })
      const page = await context.newPage()
      const label = `${scenario.name} (${viewportName})`
      page.on('request', (request) => {
        const url = new URL(request.url())
        if (!['127.0.0.1', 'localhost'].includes(url.hostname) && url.protocol !== 'data:')
          failures.push(`${label}: request to ${url.origin}`)
      })
      page.on('console', (message) => {
        if (message.type() === 'error') failures.push(`${label}: console error ${message.text()}`)
      })
      page.on('pageerror', (error) => failures.push(`${label}: page error ${error.message}`))
      await page.goto(loginUrl(), { waitUntil: 'networkidle' })
      await page.locator('#kc-page-title').waitFor()
      await scenario.run(page)
      await assertNoEnglish(page, label)
      await assertBrand(page, label)
      if (viewportName === 'desktop') await runAxe(page, label)
      await screenshot(page, scenario.name, viewportName)
      await context.close()
    }
  }
} finally {
  await browser.close()
}

for (const line of results) console.log(`ok  ${line}`)
if (failures.length > 0) {
  for (const failure of failures) console.error(`FAIL ${failure}`)
  process.exit(1)
}
console.log(
  `Keycloak smoke passed: ${scenarios.length} scenarios x ${Object.keys(viewports).length} viewports (browser locale en-US, dark preference: the theme stays Vietnamese and light).`,
)
