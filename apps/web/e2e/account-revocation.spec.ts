import type { Page } from '@playwright/test'
import { createActivatedUser, expect, expectDashboard, signIn, test } from './support'

const OK = 0
const UNAUTHENTICATED = 16

/**
 * The gRPC status GetCurrentUser gets with the page's session (gRPC-Web, same
 * origin, the browser's own cookie): 0 while it is valid, 16 once revoked.
 */
async function sessionStatus(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const response = await fetch('/vietstar.identity.v1.AuthService/GetCurrentUser', {
      method: 'POST',
      headers: { 'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1' },
      body: new Uint8Array([0, 0, 0, 0, 0]),
    })
    const header = response.headers.get('grpc-status')
    if (header !== null) return Number(header)
    // A unary answer carries its status in the trailer frame (flag 0x80) after the message.
    const bytes = new Uint8Array(await response.arrayBuffer())
    for (let i = 0; i + 5 <= bytes.length;) {
      const length = new DataView(bytes.buffer, i + 1, 4).getUint32(0)
      if ((bytes[i] ?? 0) & 0x80) {
        const trailer = new TextDecoder().decode(bytes.slice(i + 5, i + 5 + length))
        return Number(/grpc-status:\s*(\d+)/.exec(trailer)?.[1] ?? -1)
      }
      i += 5 + length
    }
    return -1
  })
}

/** Milliseconds from `started` until the page's session is refused; fails after `limitMs`. */
async function untilRevoked(page: Page, started: number, limitMs: number): Promise<number> {
  await expect
    .poll(() => sessionStatus(page), {
      message: `session still valid after ${limitMs} ms`,
      // At least 1 ms: a zero timeout would poll forever.
      timeout: Math.max(1, started + limitMs - Date.now()),
      intervals: [50],
    })
    .toBe(UNAUTHENTICATED)
  return Date.now() - started
}

function record(name: string, milliseconds: number): void {
  test.info().annotations.push({ type: name, description: `${milliseconds} ms` })
}

test('disabling a user ends their open session at once and keeps them out', async ({ adminPage: page, browser }) => {
  const user = await createActivatedUser(page, browser, 'e2e-disable')
  const userContext = await browser.newContext()
  const userPage = await userContext.newPage()
  await signIn(userPage, user.username, user.password)
  await expectDashboard(userPage)
  expect(await sessionStatus(userPage)).toBe(OK)

  await page.goto(`/admin/users/${user.id}`)
  await page.getByRole('button', { name: 'Vô hiệu hóa' }).click()
  const dialog = page.getByRole('alertdialog', { name: 'Vô hiệu hóa tài khoản?' })
  const started = Date.now()
  await dialog.getByRole('button', { name: 'Vô hiệu hóa' }).click()
  await expect(page.getByText('Đã vô hiệu hóa', { exact: true })).toBeVisible()
  // Revocation is part of the disabling transaction: the very next request is refused.
  expect(await sessionStatus(userPage)).toBe(UNAUTHENTICATED)
  record('disable-to-refused', Date.now() - started)

  // The open tab goes to sign-in on its next navigation and never back to the dashboard:
  // Keycloak refuses the disabled account, or (before the worker has told Keycloak)
  // the application refuses it after Keycloak's answer.
  await userPage.goto('/profile')
  await expect(userPage.locator('#username').or(userPage.getByText('Tài khoản không thể đăng nhập')).first()).toBeVisible()
  await expect(userPage.getByRole('heading', { level: 1, name: 'Tổng quan' })).toHaveCount(0)
  await userContext.close()
})

test('signing out at Keycloak ends the application session through back-channel logout', async ({ adminPage: page, browser }) => {
  // A user of its own: the administrator's stored session is shared with the other tests.
  const user = await createActivatedUser(page, browser, 'e2e-idp-logout')
  const userContext = await browser.newContext()
  const userPage = await userContext.newPage()
  await signIn(userPage, user.username, user.password)
  await expectDashboard(userPage)
  expect(await sessionStatus(userPage)).toBe(OK)

  const keycloakPage = await userContext.newPage()
  await keycloakPage.goto('/auth/realms/vietstar/protocol/openid-connect/logout')
  const started = Date.now()
  await keycloakPage.locator('#kc-logout').click()
  record('keycloak-logout-to-refused', await untilRevoked(userPage, started, 5_000))

  await userPage.goto('/profile')
  await expect(userPage.locator('#username')).toBeVisible()
  await userContext.close()
})
