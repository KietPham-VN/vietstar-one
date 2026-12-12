import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { test as base, type Browser, type BrowserContext, type BrowserContextOptions, expect, type Page } from '@playwright/test'
import { vi as text } from '../src/i18n/vi'

export { expect, text }

/** The administrator's signed-in browser state, written once per run by auth.setup.ts. */
export const ADMIN_STATE = join(import.meta.dirname, '.auth', 'admin.json')

/** Fills `{{name}}` placeholders of a translation, as i18next does. */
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

export async function login(page: Page, identifier: string, password: string): Promise<void> {
  await page.goto('/login')
  await page.getByLabel(text.auth.login.identifier, { exact: true }).fill(identifier)
  await page.getByLabel(text.auth.login.password, { exact: true }).fill(password)
  await page.getByRole('button', { name: text.auth.login.submit }).click()
}

export async function expectDashboard(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: text.dashboard.title })).toBeVisible()
}

/**
 * A new browser context signed in as the administrator, reusing the session
 * from auth.setup.ts instead of signing in again (the server throttles
 * sign-ins per account and address). Opens the dashboard. Specs about signing
 * in and out themselves must keep using `login`.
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

export async function logout(page: Page): Promise<void> {
  await page.getByRole('button', { name: text.nav.userMenu }).click()
  await page.getByRole('menuitem', { name: text.nav.logout }).click()
  await expect(page).toHaveURL(/\/login(\?|$)/)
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

function findTokenLink(message: MailpitMessage, pathname: string): string | undefined {
  const body = `${message.Text}\n${message.HTML}`.replaceAll('&amp;', '&')
  for (const match of body.matchAll(/https?:\/\/[^\s"'<>]+/g)) {
    const url = new URL(match[0])
    if (url.pathname === pathname && url.searchParams.get('token')) return `${url.pathname}${url.search}`
  }
  return undefined
}

/**
 * Polls Mailpit for the newest email to `recipient` that contains a link to
 * `pathname` with a token, and returns that link as a path for page.goto.
 */
export async function waitForTokenLink(recipient: string, pathname: '/activate' | '/reset-password'): Promise<string> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const list = await mailpit<MailpitList>('/api/v1/messages')
    const candidates = list.messages.filter((m) =>
      (m.To ?? []).some((to) => to.Address.toLowerCase() === recipient.toLowerCase()),
    )
    for (const summary of candidates) {
      const link = findTokenLink(await mailpit<MailpitMessage>(`/api/v1/message/${summary.ID}`), pathname)
      if (link) return link
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`No ${pathname} email for ${recipient} arrived in Mailpit`)
}

export async function setPasswordFromLink(
  page: Page,
  link: string,
  password: string,
  labels: { submit: string; success: string },
): Promise<void> {
  await page.goto(link)
  // The token is removed from the address bar as soon as it has been read.
  await expect(page).not.toHaveURL(/token=/)
  await page.getByLabel(text.auth.newPassword, { exact: true }).fill(password)
  await page.getByLabel(text.auth.confirmPassword, { exact: true }).fill(password)
  await page.getByRole('button', { name: labels.submit }).click()
  await expect(page.getByText(labels.success)).toBeVisible()
}

export interface CreatedUser {
  id: string
  username: string
  email: string
  password: string
}

/** Admin creates a user in the UI; the user activates via the Mailpit link in a separate context. */
export async function createActivatedUser(adminPage: Page, browser: Browser, prefix: string): Promise<CreatedUser> {
  const username = uniqueUsername(prefix)
  const email = `${username}@example.test`
  const password = newPassword()

  await adminPage.goto('/admin/users/new')
  await adminPage.getByLabel(text.fields.username, { exact: true }).fill(username)
  await adminPage.getByLabel(text.fields.email, { exact: true }).fill(email)
  await adminPage.getByLabel(text.fields.displayName, { exact: true }).fill(`E2E ${username}`)
  await adminPage.getByRole('button', { name: text.users.create.submit }).click()
  await expect(adminPage).toHaveURL(/\/admin\/users\/[^/?]+\?created=true/)
  await expect(adminPage.getByText(text.status.pending)).toBeVisible()
  const id = new URL(adminPage.url()).pathname.split('/').at(-1) ?? ''

  const link = await waitForTokenLink(email, '/activate')
  const context = await browser.newContext()
  try {
    await setPasswordFromLink(await context.newPage(), link, password, {
      submit: text.auth.activate.submit,
      success: text.auth.activate.success,
    })
  } finally {
    await context.close()
  }
  return { id, username, email, password }
}
