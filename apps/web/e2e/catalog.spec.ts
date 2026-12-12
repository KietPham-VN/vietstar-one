import { randomUUID } from 'node:crypto'
import { expect, type Page, test } from '@playwright/test'
import { check, type Theme, THEMES } from './a11y'
import { testPng } from './images'
import { adminCredentials, createActivatedUser, expectDashboard, login, text } from './support'

async function setTheme(page: Page, theme: Theme) {
  await page.evaluate((value) => window.localStorage.setItem('vietstar.theme', value), theme)
  await page.reload()
}

test('staff publish a product with a photograph and visitors can browse it', async ({ browser, page }) => {
  const admin = adminCredentials()
  const suffix = randomUUID().slice(0, 8)
  const name = `Máy xay E2E ${suffix}`
  const slug = `may-xay-e2e-${suffix}`

  await login(page, admin.identifier, admin.password)
  await expectDashboard(page)

  // Create a draft; the slug is suggested from the name.
  await page.goto('/admin/products/new')
  await page.getByLabel(text.catalog.fields.name, { exact: true }).fill(name)
  await expect(page.getByLabel(text.catalog.fields.slug, { exact: true })).toHaveValue(slug)
  await page.getByLabel(text.catalog.fields.brand, { exact: true }).fill('Vietstar E2E')
  await page.getByLabel(text.catalog.fields.model, { exact: true }).fill(`E2E-${suffix}`)
  await page.getByLabel(text.catalog.fields.category, { exact: true }).selectOption('grinder')
  await page.getByLabel(text.catalog.fields.condition, { exact: true }).selectOption('new')
  await page.getByLabel(text.catalog.fields.price, { exact: true }).fill('12.500.000')
  await page.getByLabel(text.catalog.fields.summary, { exact: true }).fill('Máy xay dùng cho kiểm thử tự động.')
  await page.getByLabel(text.catalog.fields.description, { exact: true }).fill('Đoạn một.\n\nĐoạn hai.')
  await page.getByRole('button', { name: text.catalog.fields.addSpec }).click()
  await page.getByLabel(`${text.catalog.fields.specLabel} 1`, { exact: true }).fill('Công suất')
  await page.getByLabel(text.catalog.fields.specValue, { exact: true }).fill('800 W')
  await page.getByRole('button', { name: text.catalog.create.submit }).click()

  await expect(page).toHaveURL(/\/admin\/products\/[^/?]+\?/)
  await expect(page.getByText(text.catalog.editor.created)).toBeVisible()
  const productUrl = new URL(page.url()).pathname
  await expect(page.getByRole('button', { name: text.catalog.editor.publish })).toBeDisabled()

  // Drafts are invisible to visitors.
  const visitor = await browser.newContext()
  const visitorPage = await visitor.newPage()
  await visitorPage.goto(`/products/${slug}`)
  await expect(visitorPage.getByRole('heading', { level: 1, name: text.site.product.notFoundTitle })).toBeVisible()

  // Upload a photograph; the server re-encodes it as JPEG.
  await page.getByLabel(text.catalog.photos.chooseFile, { exact: true }).setInputFiles({
    name: 'grinder.png',
    mimeType: 'image/png',
    buffer: testPng(),
  })
  await page.getByLabel(text.catalog.photos.altText, { exact: true }).fill('Ảnh kiểm thử máy xay')
  await page.getByRole('button', { name: text.catalog.photos.upload }).click()
  await expect(page.getByText(text.catalog.photos.uploaded)).toBeVisible()
  const photo = page.getByRole('img', { name: 'Ảnh kiểm thử máy xay' })
  await expect(photo).toBeVisible()
  const thumbnail = (await photo.getAttribute('src')) ?? ''
  expect(thumbnail).toMatch(/^\/media\/catalog\/[0-9a-f-]+\/thumbnail$/)
  const staffImage = await page.request.get(thumbnail)
  expect(staffImage.status()).toBe(200)
  expect(staffImage.headers()['content-type']).toBe('image/jpeg')
  expect(staffImage.headers()['cache-control']).toContain('no-store')
  expect((await visitor.request.get(thumbnail)).status(), 'draft photos are private').toBe(404)

  for (const theme of THEMES) {
    await setTheme(page, theme)
    await expect(photo).toBeVisible()
    await check(page, `${theme}-product-photos`)
    await page.getByRole('tab', { name: text.catalog.editor.tabDetails }).click()
    await expect(page.getByLabel(text.catalog.fields.name, { exact: true })).toHaveValue(name)
    await check(page, `${theme}-product-details`)
    await page.getByRole('tab', { name: text.catalog.editor.tabPreview }).click()
    await expect(page.getByRole('heading', { level: 2, name })).toBeVisible()
    await check(page, `${theme}-product-preview`)
    await page.getByRole('tab', { name: /^Ảnh/ }).click()
  }
  await setTheme(page, 'light')

  // Publish.
  await page.getByRole('button', { name: text.catalog.editor.publish }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: text.catalog.editor.publish }).click()
  await expect(page.getByText(text.catalog.status.published, { exact: true })).toBeVisible()

  // Visitors find it in the catalog and see the photograph.
  await visitorPage.goto(`/products?q=${encodeURIComponent(suffix)}`)
  await visitorPage.getByRole('link', { name: new RegExp(name) }).click()
  await expect(visitorPage).toHaveURL(new RegExp(`/products/${slug}$`))
  await expect(visitorPage.getByRole('heading', { level: 1, name })).toBeVisible()
  await expect(visitorPage.getByText('12.500.000')).toBeVisible()
  await expect(visitorPage.getByRole('img', { name: 'Ảnh kiểm thử máy xay' })).toBeVisible()
  const publicImage = await visitor.request.get(thumbnail)
  expect(publicImage.status()).toBe(200)
  expect(publicImage.headers()['cache-control']).toContain('public')
  for (const theme of THEMES) {
    await setTheme(visitorPage, theme)
    await expect(visitorPage.getByRole('heading', { level: 1, name })).toBeVisible()
    await check(visitorPage, `${theme}-site-product`)
    await visitorPage.goto(`/products?q=${encodeURIComponent(suffix)}`)
    await expect(visitorPage.getByRole('link', { name: new RegExp(name) })).toBeVisible()
    await check(visitorPage, `${theme}-site-products-results`)
    await visitorPage.goto(`/products/${slug}`)
  }

  // Archive: it leaves the website.
  await page.goto(productUrl)
  await page.getByRole('button', { name: text.catalog.editor.archive }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: text.catalog.editor.archive }).click()
  await expect(page.getByText(text.catalog.editor.archivedReadOnly)).toBeVisible()
  await visitorPage.goto(`/products/${slug}`)
  await expect(visitorPage.getByRole('heading', { level: 1, name: text.site.product.notFoundTitle })).toBeVisible()
  expect((await visitor.request.get(thumbnail)).status(), 'archived photos are private').toBe(404)
  await visitor.close()
})

test('staff without catalog permissions cannot manage products', async ({ browser, page }) => {
  const admin = adminCredentials()
  await login(page, admin.identifier, admin.password)
  await expectDashboard(page)
  const user = await createActivatedUser(page, browser, 'e2e-catalog')

  const context = await browser.newContext()
  const userPage = await context.newPage()
  await login(userPage, user.username, user.password)
  await expectDashboard(userPage)
  await expect(userPage.getByRole('link', { name: text.catalog.nav.products })).toHaveCount(0)
  await userPage.goto('/admin/products')
  await expect(userPage.getByTestId('permission-denied')).toBeVisible()
  await userPage.goto('/admin/site')
  await expect(userPage.getByTestId('permission-denied')).toBeVisible()
  await context.close()
})
