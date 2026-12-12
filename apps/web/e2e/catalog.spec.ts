import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { check, type Theme, THEMES } from './a11y'
import { testPng } from './images'
import { createActivatedUser, expect, expectDashboard, interpolate, login, test, text, uniqueUsername } from './support'

/** The price as the website formats it (vi-VN, whole đồng). */
const formatVnd = (value: number) => new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND', maximumFractionDigits: 0 }).format(value)

/** The document a crawler receives: no JavaScript runs. */
async function crawl(page: Page, path: string) {
  const response = await page.request.get(path, { headers: { Accept: 'text/html' } })
  return { status: response.status(), html: await response.text() }
}

/** XML from `path`, failing the test on a non-200 answer. */
async function fetchXml(page: Page, path: string): Promise<string> {
  const response = await page.request.get(path)
  expect(response.status(), `${path} status`).toBe(200)
  return response.text()
}

/**
 * Every sitemap the index at /sitemap.xml lists, concatenated. The index uses
 * the public address (VIETSTAR_PUBLIC_URL), which may differ from the test's
 * base URL, so each file is fetched by its path.
 */
async function sitemap(page: Page): Promise<string> {
  const index = await fetchXml(page, '/sitemap.xml')
  expect(index, 'sitemap.xml is a sitemap index').toContain('<sitemapindex')
  const paths = [...index.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => {
    const url = new URL(match[1].trim())
    return `${url.pathname}${url.search}`
  })
  expect(paths, 'the index lists the pages sitemap').toContain('/sitemaps/pages.xml')
  return (await Promise.all(paths.map((path) => fetchXml(page, path)))).join('\n')
}

interface ContactNumbers {
  phone: string
  zalo: string
}

/** The phone and Zalo numbers currently entered under the site contact details. */
async function contactNumbers(page: Page): Promise<ContactNumbers> {
  await page.goto('/admin/site')
  const phone = page.getByLabel(text.catalog.site.phone, { exact: true })
  await expect(phone).toBeEditable()
  return { phone: await phone.inputValue(), zalo: await page.getByLabel(text.catalog.site.zaloPhone, { exact: true }).inputValue() }
}

/** Phone and Zalo numbers for the website's contact actions. */
async function setContactNumbers(page: Page, { phone, zalo }: ContactNumbers) {
  await page.goto('/admin/site')
  await page.getByLabel(text.catalog.site.phone, { exact: true }).fill(phone)
  await page.getByLabel(text.catalog.site.zaloPhone, { exact: true }).fill(zalo)
  await page.getByRole('button', { name: text.common.save }).click()
  await expect(page.getByText(text.catalog.site.saved)).toBeVisible()
}

async function setTheme(page: Page, theme: Theme) {
  await page.evaluate((value) => window.localStorage.setItem('vietstar.theme', value), theme)
  await page.reload()
}

test('staff publish a product with a photograph and visitors can browse it', async ({ browser, adminPage: page }) => {
  const suffix = randomUUID().slice(0, 8)
  const name = `Máy xay E2E ${suffix}`
  const slug = `may-xay-e2e-${suffix}`
  const photosTab = interpolate(text.catalog.editor.tabPhotos, { count: 1 })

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
  expect((await crawl(visitorPage, `/products/${slug}`)).status, 'drafts are 404 for crawlers').toBe(404)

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
    await page.getByRole('tab', { name: photosTab }).click()
  }
  await setTheme(page, 'light')

  // Publish.
  await page.getByRole('button', { name: text.catalog.editor.publish }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: text.catalog.editor.publish }).click()
  await expect(page.getByText(text.catalog.status.published, { exact: true })).toBeVisible()

  // Crawlers and link previews get the product in the first response.
  const document = await crawl(visitorPage, `/products/${slug}`)
  expect(document.status).toBe(200)
  expect(document.html).toContain(`<title>${name} – Vietstar E2E E2E-${suffix} | `)
  expect(document.html).toMatch(new RegExp(`<link rel="canonical" href="https?://[^"]+/products/${slug}"`))
  expect(document.html).toMatch(/<meta property="og:image" content="https?:\/\/[^"]+\/media\/catalog\/[0-9a-f-]+\/display"/)
  expect(document.html).toContain('"@type":"Product"')
  expect(document.html).toContain('"price":12500000,"priceCurrency":"VND"')
  expect(document.html).toContain(`<h1>${name}</h1>`)
  expect(document.html).toContain('<td>800 W</td>')
  expect(await sitemap(visitorPage)).toContain(`/products/${slug}</loc>`)

  // Phone and Zalo actions come from the contact details staff entered; the
  // details the site had before are put back afterwards.
  const originalNumbers = await contactNumbers(page)
  await setContactNumbers(page, { phone: '0901 234 567', zalo: '0901 234 568' })
  try {

    // Visitors find it without typing accents and see the photograph.
    await visitorPage.goto(`/products?q=${encodeURIComponent(`may xay e2e ${suffix}`)}`)
    await visitorPage.getByRole('link', { name: new RegExp(name) }).click()
    await expect(visitorPage).toHaveURL(new RegExp(`/products/${slug}$`))
    await expect(visitorPage.getByRole('heading', { level: 1, name })).toBeVisible()
    await expect(visitorPage.getByText(formatVnd(12_500_000), { exact: true })).toBeVisible()
    await expect(visitorPage.getByRole('img', { name: 'Ảnh kiểm thử máy xay' })).toBeVisible()
    await expect(visitorPage).toHaveTitle(new RegExp(`^${name} – `))
    await expect(visitorPage.getByRole('link', { name: new RegExp(text.site.contact.zalo) }).first()).toHaveAttribute(
      'href',
      'https://zalo.me/0901234568',
    )
    await expect(visitorPage.getByRole('link', { name: new RegExp(text.site.contact.call) }).first()).toHaveAttribute('href', 'tel:0901234567')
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

    // Phones: the gallery fits and the contact actions stay in reach.
    await visitorPage.setViewportSize({ width: 390, height: 844 })
    for (const theme of THEMES) {
      await setTheme(visitorPage, theme)
      await expect(visitorPage.getByRole('heading', { level: 1, name })).toBeVisible()
      const bar = visitorPage.getByTestId('mobile-contact-bar')
      await expect(bar.getByRole('link', { name: new RegExp(text.site.contact.zalo) })).toBeVisible()
      await expect(bar).toBeInViewport()
      await check(visitorPage, `${theme}-site-product-mobile`)
      await visitorPage.goto('/products')
      await check(visitorPage, `${theme}-site-products-mobile`)
      await visitorPage.goto(`/products/${slug}`)
    }
  } finally {
    await setContactNumbers(page, originalNumbers)
  }

  // Archive: it leaves the website.
  await page.goto(productUrl)
  await page.getByRole('button', { name: text.catalog.editor.archive }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: text.catalog.editor.archive }).click()
  await expect(page.getByText(text.catalog.editor.archivedReadOnly)).toBeVisible()
  await visitorPage.goto(`/products/${slug}`)
  await expect(visitorPage.getByRole('heading', { level: 1, name: text.site.product.notFoundTitle })).toBeVisible()
  expect((await visitor.request.get(thumbnail)).status(), 'archived photos are private').toBe(404)
  expect((await crawl(visitorPage, `/products/${slug}`)).status).toBe(404)
  expect(await sitemap(visitorPage)).not.toContain(`/products/${slug}</loc>`)
  await visitor.close()
})

test('staff without catalog permissions cannot manage products', async ({ browser, adminPage: page }) => {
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

test('changing a live product needs the permission to publish', async ({ browser, adminPage: page }) => {
  const suffix = randomUUID().slice(0, 8)
  const name = `Máy pha E2E ${suffix}`
  const photosTab = interpolate(text.catalog.editor.tabPhotos, { count: 1 })

  // A role that may edit product details, but neither publish nor manage photographs.
  const roleName = uniqueUsername('e2e-writer')
  await page.goto('/admin/roles/new')
  await page.getByLabel(text.fields.name, { exact: true }).fill(roleName)
  await page.getByLabel(/catalog\.products\.read/).check()
  await page.getByLabel(/catalog\.products\.update/).check()
  await page.getByRole('button', { name: text.roles.editor.create }).click()
  // Wait for the role to exist: /admin/roles/new itself must not satisfy this,
  // or navigating on would abort the create request.
  await expect(page.getByText(text.roles.editor.created)).toBeVisible()
  await expect(page).toHaveURL(/\/admin\/roles\/(?!new$)[^/]+$/)
  const user = await createActivatedUser(page, browser, 'e2e-writer')
  await page.goto(`/admin/users/${user.id}`)
  await page.getByRole('tab', { name: text.ui.userDetail.tabAccess }).click()
  await page.getByLabel(text.fields.role, { exact: true }).selectOption({ label: roleName })
  await page.getByRole('button', { name: text.users.assignments.assign }).click()
  await expect(page.getByText(text.users.assignments.assigned)).toBeVisible()

  // The administrator publishes a product.
  await page.goto('/admin/products/new')
  await page.getByLabel(text.catalog.fields.name, { exact: true }).fill(name)
  await page.getByLabel(text.catalog.fields.category, { exact: true }).selectOption('espresso_machine')
  await page.getByLabel(text.catalog.fields.condition, { exact: true }).selectOption('refurbished')
  await page.getByRole('button', { name: text.catalog.create.submit }).click()
  await expect(page.getByText(text.catalog.editor.created)).toBeVisible()
  const productPath = new URL(page.url()).pathname
  await page.getByLabel(text.catalog.photos.chooseFile, { exact: true }).setInputFiles({ name: 'machine.png', mimeType: 'image/png', buffer: testPng() })
  await page.getByRole('button', { name: text.catalog.photos.upload }).click()
  await expect(page.getByText(text.catalog.photos.uploaded)).toBeVisible()
  await page.getByRole('button', { name: text.catalog.editor.publish }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: text.catalog.editor.publish }).click()
  await expect(page.getByText(text.catalog.status.published, { exact: true })).toBeVisible()

  // The writer may look, but the live product is read-only for them.
  const context = await browser.newContext()
  const writer = await context.newPage()
  await login(writer, user.username, user.password)
  await expectDashboard(writer)
  await writer.goto(productPath)
  await expect(writer.getByText(text.catalog.editor.liveReadOnly)).toBeVisible()
  await expect(writer.getByLabel(text.catalog.fields.name, { exact: true })).toBeDisabled()
  await writer.getByRole('tab', { name: photosTab }).click()
  await expect(writer.getByLabel(text.catalog.photos.chooseFile, { exact: true })).toHaveCount(0)
  await check(writer, 'light-product-live-read-only')

  // Back in draft, details are editable again; photographs still are not.
  await page.goto(productPath)
  await page.getByRole('button', { name: text.catalog.editor.unpublish }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: text.catalog.editor.unpublish }).click()
  await expect(page.getByText(text.catalog.status.draft, { exact: true })).toBeVisible()
  await writer.goto(productPath)
  await expect(writer.getByLabel(text.catalog.fields.name, { exact: true })).toBeEnabled()
  await expect(writer.getByText(text.catalog.editor.liveReadOnly)).toHaveCount(0)
  await writer.getByRole('tab', { name: photosTab }).click()
  await expect(writer.getByLabel(text.catalog.photos.chooseFile, { exact: true })).toHaveCount(0)
  await context.close()

  await page.goto(productPath)
  await page.getByRole('button', { name: text.catalog.editor.archive }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: text.catalog.editor.archive }).click()
  await expect(page.getByText(text.catalog.editor.archivedReadOnly)).toBeVisible()
})
