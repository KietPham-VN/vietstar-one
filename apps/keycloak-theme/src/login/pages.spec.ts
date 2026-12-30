import axe from 'axe-core'
import english from 'keycloakify/login/i18n/messages_defaultSet/en'
import { afterEach, describe, expect, it } from 'vitest'
import { renderPage, type RenderedPage } from '../testing/render-page'
import vietnamese from './i18n/messages_vi'
import { hasVietstarPage } from './KcPage'
import { mockPages } from './mocks'

/** English default messages that differ from their Vietnamese text, as fragments between placeholders. */
const englishFragments = Object.entries(english as Record<string, string>)
  .filter(([key, value]) => value !== (vietnamese as Record<string, string>)[key])
  .flatMap(([, value]) => value.replace(/<[^<>]+>/g, ' ').split(/\{\d+\}/))
  .map((fragment) => fragment.trim())
  // Single words such as "OTP" or "Email" are shared with Vietnamese; check phrases.
  .filter((fragment) => fragment.length >= 12 && /\s/.test(fragment))

async function axeViolations(root: HTMLElement): Promise<string[]> {
  const result = await axe.run(root, {
    iframes: false,
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
    // jsdom has no layout or computed colors; contrast is checked on the tokens (scripts/contrast.test.mjs)
    // and in a real browser against Keycloak (scripts/keycloak-smoke.mjs).
    rules: { 'color-contrast': { enabled: false } },
  })
  return result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`)
}

let page: RenderedPage | undefined
afterEach(() => {
  page?.destroy()
  page = undefined
})

describe('every page in the Vietstar template', () => {
  it('checks against the English default messages', () => {
    expect(englishFragments).toContain('Sign in to your account')
    expect(englishFragments.length).toBeGreaterThan(200)
  })

  for (const { pageId, variant } of mockPages) {
    it(`renders ${pageId} (${variant}) in Vietnamese, accessibly`, async () => {
      page = await renderPage(pageId, variant)
      const { root } = page

      expect(root.querySelector('.vs-brand__name')?.textContent?.trim()).toBe('Vietstar One')
      expect(root.querySelector('.vs-brand__logo')).not.toBeNull()
      const home = root.querySelector('.vs-home')
      expect([home?.textContent?.trim(), home?.getAttribute('href')]).toEqual(['Trang chủ', '/'])
      const title = root.querySelector('#kc-page-title')?.textContent?.trim() ?? ''
      expect(title.length, 'page title').toBeGreaterThan(0)

      const text = page.visibleText()
      const leaked = englishFragments.filter((fragment) => text.includes(fragment))
      expect(leaked, 'English text visible').toEqual([])

      expect(await axeViolations(root)).toEqual([])
    })
  }
})

describe('Keycloak form contract (presentation only)', () => {
  it('login keeps the form action, field names and the ids the end-to-end tests use', async () => {
    page = await renderPage('login.ftl')
    const form = page.root.querySelector<HTMLFormElement>('form#kc-form-login')
    expect(form?.getAttribute('method')).toBe('post')
    expect(form?.getAttribute('action')).toBe(page.kcContext.url.loginAction)

    const username = page.root.querySelector<HTMLInputElement>('#username')
    const password = page.root.querySelector<HTMLInputElement>('#password')
    const submit = page.root.querySelector<HTMLInputElement>('#kc-login')
    expect(username?.name).toBe('username')
    expect(username?.autocomplete).toBe('username')
    expect(password?.name).toBe('password')
    expect(password?.type).toBe('password')
    expect(password?.autocomplete).toBe('current-password')
    expect(submit?.type).toBe('submit')
    expect(submit?.name).toBe('login')
    expect(submit?.value).toBe('Đăng nhập')
    expect(page.root.querySelector<HTMLInputElement>('input[type=hidden][name=credentialId]')).not.toBeNull()
    expect(page.root.querySelector('label[for=username]')?.textContent?.trim()).toBe('Tên đăng nhập hoặc email')
    expect(page.root.querySelector('label[for=password]')?.textContent?.trim()).toBe('Mật khẩu')
    expect(page.root.querySelector('#kc-page-title')?.textContent?.trim()).toBe('Đăng nhập')
    expect(page.root.querySelector('a[href]')?.textContent).toBeDefined()
    expect(page.root.textContent).toContain('Quên mật khẩu?')
  })

  it('login shows invalid credentials under the field and links it with aria-describedby', async () => {
    page = await renderPage('login.ftl', 'invalid')
    const error = page.root.querySelector('#input-error')
    expect(error?.textContent?.trim()).toBe('Thông tin đăng nhập không đúng.')
    expect(page.root.querySelector('#username')?.getAttribute('aria-describedby')).toBe('input-error')
    expect(page.root.querySelector('#username')?.getAttribute('aria-invalid')).toBe('true')
    expect(page.root.querySelector('#password')?.getAttribute('aria-describedby')).toBe('input-error')
    expect(page.root.querySelector<HTMLInputElement>('#username')?.value).toBe('nhanvien01')
    // The same message is not repeated as a page alert.
    expect(page.root.querySelector('#kc-message')).toBeNull()
  })

  it('login shows brute-force lockout and disabled-account messages as alerts', async () => {
    page = await renderPage('login.ftl', 'locked')
    let alert = page.root.querySelector('#kc-message')
    expect(alert?.getAttribute('role')).toBe('alert')
    expect(alert?.textContent?.trim()).toBe('Bạn đã đăng nhập sai quá nhiều lần. Vui lòng thử lại sau ít phút.')
    page.destroy()

    page = await renderPage('login.ftl', 'disabled')
    alert = page.root.querySelector('#kc-message')
    expect(alert?.textContent?.trim()).toBe('Tài khoản đã bị vô hiệu hoá. Vui lòng liên hệ quản trị viên.')
  })

  it('password toggle is a labelled button that reveals the password', async () => {
    page = await renderPage('login.ftl')
    const toggle = page.root.querySelector<HTMLButtonElement>('.vs-input-group__toggle')
    expect(toggle?.type).toBe('button')
    expect(toggle?.getAttribute('aria-label')).toBe('Hiện mật khẩu')
    expect(toggle?.getAttribute('aria-pressed')).toBe('false')
    toggle?.click()
    await new Promise((resolve) => setTimeout(resolve))
    expect(page.root.querySelector<HTMLInputElement>('#password')?.type).toBe('text')
    expect(toggle?.getAttribute('aria-label')).toBe('Ẩn mật khẩu')
  })

  it('reset password posts username to the login action', async () => {
    page = await renderPage('login-reset-password.ftl')
    const form = page.root.querySelector<HTMLFormElement>('form#kc-reset-password-form')
    expect(form?.getAttribute('action')).toBe(page.kcContext.url.loginAction)
    expect(page.root.querySelector<HTMLInputElement>('#username')?.name).toBe('username')
    expect(page.root.querySelector('#kc-page-title')?.textContent?.trim()).toBe('Quên mật khẩu')
  })

  it('update password keeps password-new, password-confirm and logout-sessions', async () => {
    page = await renderPage('login-update-password.ftl')
    expect(page.root.querySelector<HTMLInputElement>('#password-new')?.name).toBe('password-new')
    expect(page.root.querySelector<HTMLInputElement>('#password-new')?.autocomplete).toBe('new-password')
    expect(page.root.querySelector<HTMLInputElement>('#password-confirm')?.name).toBe('password-confirm')
    expect(page.root.querySelector<HTMLInputElement>('#logout-sessions')?.name).toBe('logout-sessions')
    // Ticked by default, as in Keycloak's own theme: a new password (a recovery, say) ends the other sessions.
    expect(page.root.querySelector<HTMLInputElement>('#logout-sessions')?.checked).toBe(true)
    expect(page.root.querySelector('button[name=cancel-aia]')).toBeNull()
    expect(page.root.querySelector('#kc-page-title')?.textContent?.trim()).toBe('Đặt mật khẩu mới')
  })

  it('application-initiated password change offers Cancel (cancel-aia)', async () => {
    page = await renderPage('login-update-password.ftl', 'app-initiated')
    const cancel = page.root.querySelector<HTMLButtonElement>('button[name=cancel-aia]')
    expect(cancel?.value).toBe('true')
    expect(cancel?.textContent?.trim()).toBe('Hủy')
  })

  it('password mismatch is linked to the confirmation field', async () => {
    page = await renderPage('login-update-password.ftl', 'mismatch')
    expect(page.root.querySelector('#password-confirm')?.getAttribute('aria-describedby')).toBe('input-error-password-confirm')
    expect(page.root.querySelector('#input-error-password-confirm')?.textContent?.trim()).toBe('Mật khẩu nhập lại không khớp.')
  })

  it('OTP keeps the otp field, credential choice and the try-another-way form', async () => {
    page = await renderPage('login-otp.ftl')
    expect(page.root.querySelector<HTMLInputElement>('#otp')?.name).toBe('otp')
    expect(page.root.querySelector<HTMLInputElement>('#kc-login')?.type).toBe('submit')
    expect(page.root.querySelector('#kc-attempted-username')?.textContent?.trim()).toBe('nhanvien01')
    const tryAnother = page.root.querySelector<HTMLFormElement>('#kc-select-try-another-way-form')
    expect(tryAnother?.querySelector<HTMLInputElement>('input[name=tryAnotherWay]')?.value).toBe('on')
    expect(tryAnother?.querySelector('button')?.textContent?.trim()).toBe('Dùng phương thức khác')
    page.destroy()

    page = await renderPage('login-otp.ftl', 'invalid')
    expect(page.root.querySelectorAll('input[type=radio][name=selectedCredentialId]')).toHaveLength(2)
    expect(page.root.querySelector('#otp')?.getAttribute('aria-describedby')).toBe('input-error-otp-code')
  })

  it('authenticator setup keeps totp, totpSecret, userLabel and mode', async () => {
    page = await renderPage('login-config-totp.ftl', 'manual')
    for (const name of ['totp', 'totpSecret', 'userLabel', 'mode', 'logout-sessions']) {
      expect(page.root.querySelector(`[name="${name}"]`), name).not.toBeNull()
    }
    expect(page.root.querySelector('button[name=cancel-aia]')).not.toBeNull()
  })

  it('select authenticator submits authenticationExecution', async () => {
    page = await renderPage('select-authenticator.ftl')
    const buttons = page.root.querySelectorAll<HTMLButtonElement>('button[name=authenticationExecution]')
    expect([...buttons].map((button) => button.value)).toEqual(['exec-otp', 'exec-webauthn'])
    expect(page.root.textContent).toContain('Ứng dụng xác thực')
  })

  it('logout confirmation posts session_code and confirmLogout', async () => {
    page = await renderPage('logout-confirm.ftl')
    expect(page.root.querySelector<HTMLInputElement>('input[name=session_code]')?.type).toBe('hidden')
    expect(page.root.querySelector<HTMLInputElement>('#kc-logout')?.name).toBe('confirmLogout')
  })

  it('page expired offers restart and continue with Keycloak links', async () => {
    page = await renderPage('login-page-expired.ftl')
    expect(page.root.querySelector('#loginRestartLink')?.getAttribute('href')).toBe(page.kcContext.url.loginRestartFlowUrl)
    expect(page.root.querySelector('#loginContinueLink')?.getAttribute('href')).toBe(page.kcContext.url.loginAction)
    expect(page.root.querySelector('#kc-page-title')?.textContent?.trim()).toBe('Phiên xác thực đã hết hạn')
  })

  it('verify email resends through the login action, or sends and cancels when the application asked', async () => {
    page = await renderPage('login-verify-email.ftl')
    expect(page.root.textContent).toContain('nhanvien01@example.com')
    expect(page.root.querySelector('#kc-info a')?.getAttribute('href')).toBe(page.kcContext.url.loginAction)
    page.destroy()

    page = await renderPage('login-verify-email.ftl', 'app-initiated')
    expect(page.root.querySelector('#kc-send')).not.toBeNull()
    expect(page.root.querySelector('button[name=cancel-aia]')).not.toBeNull()
  })

  it('terms posts accept or cancel', async () => {
    page = await renderPage('terms.ftl')
    expect(page.root.querySelector<HTMLInputElement>('#kc-accept')?.name).toBe('accept')
    expect(page.root.querySelector<HTMLInputElement>('#kc-decline')?.name).toBe('cancel')
  })

  it('uses Vietstar markup for the listed pages and Keycloakify defaults for the rest', () => {
    for (const pageId of [
      'login.ftl',
      'login-reset-password.ftl',
      'login-update-password.ftl',
      'login-verify-email.ftl',
      'info.ftl',
      'error.ftl',
      'login-page-expired.ftl',
      'logout-confirm.ftl',
      'frontchannel-logout.ftl',
      'login-otp.ftl',
      'login-config-totp.ftl',
      'select-authenticator.ftl',
      'terms.ftl',
    ] as const) {
      expect(hasVietstarPage(pageId), pageId).toBe(true)
    }
    expect(hasVietstarPage('webauthn-authenticate.ftl')).toBe(false)
  })
})
