import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  test as base,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  expect,
  type Locator,
  type Page,
} from '@playwright/test'

export { expect }

/** The administrator's signed-in browser state, written once per run by auth.setup.ts. */
export const ADMIN_STATE = join(import.meta.dirname, '.auth', 'admin.json')

/** Fills `{{name}}` placeholders in test expectations. */
export function interpolate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values[name]))
}

export const SESSION_COOKIE_NAMES = ['__Host-vietstar_session', 'vietstar_session']

const MAILPIT_URL = process.env.MAILPIT_URL ?? 'http://127.0.0.1:18025'

export function adminCredentials(): { identifier: string; password: string } {
  const identifier = process.env.E2E_ADMIN_IDENTIFIER
  const password = process.env.E2E_ADMIN_PASSWORD
  if (!identifier || !password) {
    throw new Error('Set E2E_ADMIN_IDENTIFIER and E2E_ADMIN_PASSWORD to run the E2E suite.')
  }
  return { identifier, password }
}

/** Unique, valid username (lowercase letters, digits, '.', '_' and '-'). */
export function uniqueUsername(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`
}

export function newPassword(): string {
  return `E2e pass ${randomUUID()}`
}

/**
 * Fills Keycloak's sign-in form, which the BFF shows after /login redirects to
 * /api/auth/login. Starts from /login unless the page is already there (a spec
 * that was sent to sign in by the application passes `{ from: 'current' }`).
 */
export async function signIn(
  page: Page,
  identifier: string,
  password: string,
  options: { from?: 'login' | 'current' } = {},
): Promise<void> {
  if (options.from !== 'current') await page.goto('/login')
  await fillKeycloakSignIn(page, identifier, password)
}

/**
 * Keeps the application's /login page on screen: it normally leaves at once for
 * /api/auth/login (Keycloak). A 204 answer to that navigation leaves the current
 * document in place, so its own states (expired banner, fallback link) can be checked.
 */
export async function holdSignInRedirect(page: Page): Promise<void> {
  await page.route('**/api/auth/login**', (route) => route.fulfill({ status: 204 }))
}

/** Keycloak's sign-in form is on screen (the application sent the browser to sign in). */
export async function expectKeycloakSignIn(page: Page): Promise<void> {
  await expect(page.locator('#username')).toBeVisible()
  await expect(page.locator('#kc-login')).toBeVisible()
}

/** Keycloak's own form (ids from its login theme): username, password, submit. */
export async function fillKeycloakSignIn(page: Page, identifier: string, password: string): Promise<void> {
  await expect(page.locator('#username')).toBeVisible()
  await page.locator('#username').fill(identifier)
  await page.locator('#password').fill(password)
  await page.locator('#kc-login').click()
}

export async function expectDashboard(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: 'Tổng quan' })).toBeVisible()
}

/**
 * A new browser context signed in as the administrator, reusing the session
 * from auth.setup.ts instead of signing in again (the server throttles
 * sign-ins per account and address). Opens the dashboard. Specs about signing
 * in and out themselves must keep using `signIn`.
 */
export async function adminContext(
  browser: Browser,
  options: BrowserContextOptions = {},
  beforeLoad?: (page: Page) => Promise<void>,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ ...options, storageState: ADMIN_STATE })
  const page = await context.newPage()
  await beforeLoad?.(page)
  await page.goto('/dashboard')
  await expectDashboard(page)
  return { context, page }
}

/** `test` with `adminPage`: a page signed in as the administrator, on the dashboard. */
export const test = base.extend<{ adminPage: Page }>({
  adminPage: async ({ browser }, provide) => {
    const { context, page } = await adminContext(browser)
    await provide(page)
    await context.close()
  },
})

/**
 * Signs out from the user menu: the application posts the logout form to the
 * BFF, which ends the Keycloak session and returns to the website.
 */
export async function logout(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Tài khoản' }).click()
  await page.getByRole('menuitem', { name: 'Đăng xuất' }).click()
  await page.waitForURL((url) => !url.pathname.startsWith('/api/auth/'))
}

export async function sessionCookie(context: BrowserContext) {
  return (await context.cookies()).find((cookie) => SESSION_COOKIE_NAMES.includes(cookie.name))
}

interface MailpitAddress {
  Address: string
}
interface MailpitSummary {
  ID: string
  To: MailpitAddress[] | null
}
interface MailpitList {
  messages: MailpitSummary[]
}
interface MailpitMessage {
  ID: string
  Text: string
  HTML: string
}

async function mailpit<T>(path: string): Promise<T> {
  const response = await fetch(new URL(path, MAILPIT_URL), { signal: AbortSignal.timeout(5_000) })
  if (!response.ok) throw new Error(`Mailpit ${path} returned ${response.status}`)
  return (await response.json()) as T
}

/** Keycloak's action-token link (execute-actions email: set the first password). */
function findActionLink(message: MailpitMessage): string | undefined {
  const body = `${message.Text}\n${message.HTML}`.replaceAll('&amp;', '&')
  for (const match of body.matchAll(/https?:\/\/[^\s"'<>]+/g)) {
    const url = new URL(match[0])
    if (url.pathname.endsWith('/login-actions/action-token') && url.searchParams.get('key')) return url.href
  }
  return undefined
}

function addressedTo(recipient: string) {
  return (m: MailpitSummary) => (m.To ?? []).some((to) => to.Address.toLowerCase() === recipient.toLowerCase())
}

/** The ids of the messages Mailpit holds for `recipient` now, so a later wait can skip them. */
export async function mailIds(recipient: string): Promise<Set<string>> {
  const list = await mailpit<MailpitList>('/api/v1/messages')
  return new Set(list.messages.filter(addressedTo(recipient)).map((m) => m.ID))
}

/**
 * Polls Mailpit for the newest Keycloak action email to `recipient` and returns its link; messages in `seen`
 * (an earlier activation email, say) are skipped.
 */
export async function waitForActionLink(recipient: string, seen: ReadonlySet<string> = new Set()): Promise<string> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const list = await mailpit<MailpitList>('/api/v1/messages')
    const candidates = list.messages.filter((m) => addressedTo(recipient)(m) && !seen.has(m.ID))
    for (const summary of candidates) {
      const link = findActionLink(await mailpit<MailpitMessage>(`/api/v1/message/${summary.ID}`))
      if (link) return link
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`No Keycloak action email for ${recipient} arrived in Mailpit`)
}

/** Opens a Keycloak action link and sets the password on Keycloak's update-password form. */
export async function setPasswordInKeycloak(page: Page, link: string, password: string): Promise<void> {
  await page.goto(link)
  // Keycloak may first list the required actions with a link to proceed. The theme renders in the
  // browser, so wait for whichever page arrives instead of checking once right after navigation.
  const proceed = page.getByRole('link', { name: /proceed|tiếp tục/i })
  const passwordNew = page.locator('#password-new')
  await expect(passwordNew.or(proceed)).toBeVisible()
  if (await proceed.isVisible()) await proceed.click()
  await expect(passwordNew).toBeVisible()
  await page.locator('#password-new').fill(password)
  await page.locator('#password-confirm').fill(password)
  await page.locator('input[type="submit"], button[type="submit"]').first().click()
}

export interface CreatedUser {
  id: string
  username: string
  email: string
  password: string
}

/**
 * Admin creates a user in the UI; the user sets a password through Keycloak's
 * action email (via Mailpit) in a separate context.
 */
export async function createActivatedUser(adminPage: Page, browser: Browser, prefix: string): Promise<CreatedUser> {
  const username = uniqueUsername(prefix)
  const email = `${username}@example.test`
  const password = newPassword()

  await adminPage.goto('/admin/users/new')
  await adminPage.getByLabel('Tên đăng nhập', { exact: true }).fill(username)
  await adminPage.getByLabel('Email', { exact: true }).fill(email)
  await adminPage.getByLabel('Tên hiển thị', { exact: true }).fill(`E2E ${username}`)
  await adminPage.getByRole('button', { name: 'Tạo người dùng' }).click()
  await expect(adminPage).toHaveURL(/\/admin\/users\/[^/?]+\?created=true/)
  await expect(adminPage.getByText('Chờ kích hoạt')).toBeVisible()
  const id = new URL(adminPage.url()).pathname.split('/').at(-1) ?? ''

  const link = await waitForActionLink(email)
  const context = await browser.newContext()
  try {
    await setPasswordInKeycloak(await context.newPage(), link, password)
  } finally {
    await context.close()
  }
  return { id, username, email, password }
}

/**
 * Pages a list (by name, a page at a time; the stack holds earlier runs) forward with the cursor footer in `scope`
 * until `row` is shown. A list that reloads after a change may still show its old pages, whose last "Sau" is disabled:
 * reaching the end without the row starts again from the page then shown (a reload goes back to page 1), until the
 * time runs out.
 */
export async function pageTo(scope: Page | Locator, row: Locator): Promise<void> {
  const footer = scope.getByRole('navigation', { name: 'Phân trang' })
  const shown = footer.getByText(/^Trang \d+$/)
  const next = footer.getByRole('button', { name: 'Sau' })
  // toPass does not cancel its callback at the deadline: the loop stops at its next step once toPass has settled.
  let settled = false
  await expect(async () => {
    for (;;) {
      if (settled) throw new Error('pageTo stopped after its deadline')
      if ((await row.count()) > 0) return
      // A list that fits one page has no footer.
      if ((await footer.count()) === 0 || (await next.isDisabled())) throw new Error('the row is on none of the pages shown yet')
      const before = await shown.textContent()
      await next.click()
      await expect(shown).not.toHaveText(before ?? '')
    }
  })
    .toPass({ timeout: 30_000 })
    .finally(() => {
      settled = true
    })
  await expect(row).toBeVisible()
}

/** Publishes the recipe drafted in `form` through the button `name` and the confirmation of what it changes, naming `change`. */
export async function publishRecipe(page: Page, form: Page | Locator, name: string, change: string): Promise<void> {
  await form.getByRole('button', { name }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm.getByRole('listitem').filter({ hasText: change })).toBeVisible()
  await confirm.getByRole('button', { name }).click()
  await expect(confirm).toHaveCount(0)
}
