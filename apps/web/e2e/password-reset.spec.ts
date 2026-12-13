import { createActivatedUser, expect, expectDashboard, login, newPassword, setPasswordFromLink, test, waitForTokenLink } from './support'

test('forgot-password email resets the password and invalidates old sessions', async ({ adminPage: page, browser }) => {
  const user = await createActivatedUser(page, browser, 'e2e-reset')

  // The user has an existing session in one browser.
  const oldContext = await browser.newContext()
  const oldPage = await oldContext.newPage()
  await login(oldPage, user.username, user.password)
  await expectDashboard(oldPage)

  // ...and requests a reset from another.
  const resetContext = await browser.newContext()
  const resetPage = await resetContext.newPage()
  await resetPage.goto('/forgot-password')
  await resetPage.getByLabel('Tên đăng nhập hoặc email', { exact: true }).fill(user.email)
  await resetPage.getByRole('button', { name: 'Gửi hướng dẫn' }).click()
  await expect(
    resetPage.getByText(
      'Nếu thông tin trùng khớp với một tài khoản, email hướng dẫn đặt lại mật khẩu đã được gửi. Vui lòng kiểm tra hộp thư.',
    ),
  ).toBeVisible()

  const link = await waitForTokenLink(user.email, '/reset-password')
  const password = newPassword()
  await setPasswordFromLink(resetPage, link, password, {
    submit: 'Đặt lại mật khẩu',
    success: 'Mật khẩu đã được đặt lại. Mọi phiên đăng nhập cũ đã bị đăng xuất.',
  })

  // The old session no longer works.
  await oldPage.goto('/profile')
  await expect(oldPage).toHaveURL(/\/login\?redirect=%2Fprofile/)

  // The old password is rejected with the generic message; the new one works.
  await login(resetPage, user.username, user.password)
  await expect(resetPage.getByText('Thông tin đăng nhập không đúng.')).toBeVisible()
  await login(resetPage, user.username, password)
  await expectDashboard(resetPage)

  await oldContext.close()
  await resetContext.close()
})

test('forgot-password shows the same confirmation for unknown accounts', async ({ page }) => {
  await page.goto('/forgot-password')
  await page.getByLabel('Tên đăng nhập hoặc email', { exact: true }).fill(`nobody-${Date.now()}@example.test`)
  await page.getByRole('button', { name: 'Gửi hướng dẫn' }).click()
  await expect(
    page.getByText('Nếu thông tin trùng khớp với một tài khoản, email hướng dẫn đặt lại mật khẩu đã được gửi. Vui lòng kiểm tra hộp thư.'),
  ).toBeVisible()
})
