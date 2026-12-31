import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { check, type Theme, THEMES } from './a11y'
import { testPng } from './images'
import { DayRow, openContactForm, publishedContact, restoreContact, saveContactAs, saveContactForm } from './site-contact'
import { adminContext, createActivatedUser, expect, expectDashboard, interpolate, signIn, test, uniqueUsername } from './support'

/** The price as the website formats it (vi-VN, whole đồng). */
const formatVnd = (value: number) =>
  new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND', maximumFractionDigits: 0 }).format(value)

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
    const url = new URL((match[1] ?? '').trim())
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
  const phone = page.getByLabel('Điện thoại', { exact: true })
  await expect(phone).toBeEditable()
  return { phone: await phone.inputValue(), zalo: await page.getByLabel('Số Zalo', { exact: true }).inputValue() }
}

/** Phone and Zalo numbers for the website's contact actions. */
async function setContactNumbers(page: Page, { phone, zalo }: ContactNumbers) {
  await page.goto('/admin/site')
  await page.getByLabel('Điện thoại', { exact: true }).fill(phone)
  await page.getByLabel('Số Zalo', { exact: true }).fill(zalo)
  await page.getByRole('button', { name: 'Lưu' }).click()
  await expect(page.getByText('Đã lưu thông tin liên hệ.')).toBeVisible()
}

async function setTheme(page: Page, theme: Theme) {
  await page.emulateMedia({ colorScheme: theme })
  await page.reload()
}

test('staff publish a product with a photograph and visitors can browse it', async ({ browser, adminPage: page }) => {
  const suffix = randomUUID().slice(0, 8)
  const name = `Máy xay E2E ${suffix}`
  const slug = `may-xay-e2e-${suffix}`
  const photosTab = interpolate('Ảnh ({{count}})', { count: 1 })

  // Create a draft; the slug is suggested from the name.
  await page.goto('/admin/products/new')
  await page.getByLabel('Tên sản phẩm', { exact: true }).fill(name)
  await expect(page.getByLabel('Địa chỉ trang', { exact: true })).toHaveValue(slug)
  await page.getByLabel('Thương hiệu', { exact: true }).fill('Vietstar E2E')
  await page.getByLabel('Model', { exact: true }).fill(`E2E-${suffix}`)
  await page.getByLabel('Nhóm sản phẩm', { exact: true }).selectOption('grinder')
  await page.getByLabel('Tình trạng', { exact: true }).selectOption('new')
  await page.getByLabel('Giá tham khảo (VND)', { exact: true }).fill('12.500.000')
  await page.getByLabel('Tóm tắt', { exact: true }).fill('Máy xay dùng cho kiểm thử tự động.')
  await page.getByLabel('Mô tả chi tiết', { exact: true }).fill('Đoạn một.\n\nĐoạn hai.')
  await page.getByRole('button', { name: 'Thêm thông số' }).click()
  await page.getByLabel('Thông số 1', { exact: true }).fill('Công suất')
  await page.getByLabel('Giá trị', { exact: true }).fill('800 W')
  await page.getByRole('button', { name: 'Tạo bản nháp' }).click()

  await expect(page).toHaveURL(/\/admin\/products\/[^/?]+\?/)
  await expect(page.getByText('Đã tạo bản nháp. Hãy thêm ít nhất một ảnh trước khi hiển thị lên website.')).toBeVisible()
  const productUrl = new URL(page.url()).pathname
  await expect(page.getByRole('button', { name: 'Hiển thị lên website' })).toBeDisabled()

  // Drafts are invisible to visitors.
  const visitor = await browser.newContext()
  const visitorPage = await visitor.newPage()
  await visitorPage.goto(`/products/${slug}`)
  await expect(visitorPage.getByRole('heading', { level: 1, name: 'Không tìm thấy sản phẩm' })).toBeVisible()
  expect((await crawl(visitorPage, `/products/${slug}`)).status, 'drafts are 404 for crawlers').toBe(404)

  // Upload a photograph; the server re-encodes it as JPEG and WebP.
  await page.getByLabel('Tệp ảnh', { exact: true }).setInputFiles({
    name: 'grinder.png',
    mimeType: 'image/png',
    buffer: testPng(),
  })
  await page.getByLabel('Mô tả ảnh', { exact: true }).fill('Ảnh kiểm thử máy xay')
  await page.getByRole('button', { name: 'Tải ảnh lên' }).click()
  await expect(page.getByText('Đã tải ảnh lên.')).toBeVisible()
  const photo = page.getByRole('img', { name: 'Ảnh kiểm thử máy xay' })
  await expect(photo).toBeVisible()
  const thumbnail = (await photo.getAttribute('src')) ?? ''
  expect(thumbnail).toMatch(/^\/media\/catalog\/[0-9a-f-]+\/thumbnail$/)
  const staffImage = await page.request.get(thumbnail)
  expect(staffImage.status()).toBe(200)
  expect(staffImage.headers()['content-type']).toBe('image/jpeg')
  expect(staffImage.headers()['cache-control']).toContain('no-store')
  const webp = thumbnail.replace(/thumbnail$/, 'webp-480')
  for (const path of [thumbnail, webp]) expect((await visitor.request.get(path)).status(), 'draft photos are private').toBe(404)

  for (const theme of THEMES) {
    await setTheme(page, theme)
    await expect(photo).toBeVisible()
    await check(page, `${theme}-product-photos`)
    await page.getByRole('tab', { name: 'Thông tin' }).click()
    await expect(page.getByLabel('Tên sản phẩm', { exact: true })).toHaveValue(name)
    await check(page, `${theme}-product-details`)
    await page.getByRole('tab', { name: 'Xem trước' }).click()
    await expect(page.getByRole('heading', { level: 2, name })).toBeVisible()
    await check(page, `${theme}-product-preview`)
    await page.getByRole('tab', { name: photosTab }).click()
  }
  await setTheme(page, 'light')

  // Publish.
  await page.getByRole('button', { name: 'Hiển thị lên website' }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Hiển thị lên website' }).click()
  await expect(page.getByText('Đang hiển thị', { exact: true })).toBeVisible()

  // Crawlers and link previews get the product in the first response.
  const document = await crawl(visitorPage, `/products/${slug}`)
  expect(document.status).toBe(200)
  expect(document.html).toContain(`<title>${name} – Vietstar E2E E2E-${suffix} | `)
  expect(document.html).toMatch(new RegExp(`<link rel="canonical" href="https?://[^"]+/products/${slug}"`))
  expect(document.html).toMatch(/<meta property="og:image" content="https?:\/\/[^"]+\/media\/catalog\/[0-9a-f-]+\/display"/)
  expect(document.html).toContain('"@type":"Product"')
  // Visitors get WebP; the link preview above stays JPEG.
  expect(document.html).toContain(`srcset="${webp} 480w, `)
  expect((await visitor.request.get(webp)).headers()['content-type']).toBe('image/webp')
  expect(document.html).toContain('"price":12500000,"priceCurrency":"VND"')
  // Angular's server output carries attributes on these elements; the text is what crawlers read.
  // Specifications are a definition list (name, value) instead of the React page's table.
  expect(document.html).toMatch(new RegExp(`<h1(?: [^>]*)?>\\s*${name}\\s*</h1>`))
  expect(document.html).toMatch(/<dt(?: [^>]*)?>\s*Công suất\s*<\/dt>\s*<dd(?: [^>]*)?>\s*800 W\s*<\/dd>/)
  expect(await sitemap(visitorPage)).toContain(`/products/${slug}</loc>`)

  // Phone and Zalo actions come from the contact details staff entered; the
  // details the site had before are put back afterwards.
  const originalNumbers = await contactNumbers(page)
  await setContactNumbers(page, { phone: '0901 234 567', zalo: '0901 234 568' })
  try {
    // Visitors find it without typing accents and see the photograph.
    const query = encodeURIComponent(`may xay e2e ${suffix}`)
    await visitorPage.goto(`/products?q=${query}`)
    await visitorPage.getByRole('link', { name: new RegExp(name) }).click()
    await expect(visitorPage).toHaveURL(new RegExp(`/products/${slug}$`))
    await expect(visitorPage.getByRole('heading', { level: 1, name })).toBeVisible()
    await expect(visitorPage.getByText(formatVnd(12_500_000), { exact: true })).toBeVisible()
    await expect(visitorPage.getByRole('img', { name: 'Ảnh kiểm thử máy xay' })).toBeVisible()
    await expect(visitorPage).toHaveTitle(new RegExp(`^${name} – `))
    await expect(visitorPage.getByRole('link', { name: new RegExp('Nhắn Zalo') }).first()).toHaveAttribute(
      'href',
      'https://zalo.me/0901234568',
    )
    await expect(visitorPage.getByRole('link', { name: new RegExp('Gọi') }).first()).toHaveAttribute('href', 'tel:0901234567')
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
      await expect(bar.getByRole('link', { name: new RegExp('Nhắn Zalo') })).toBeVisible()
      await expect(bar).toBeInViewport()
      // One row of buttons, and at the end of the page the footer ends above it.
      await visitorPage.keyboard.press('End')
      await expect(bar.getByRole('link')).toHaveCount(2)
      const [call, zalo] = await bar.getByRole('link').evaluateAll((links) => links.map((link) => link.getBoundingClientRect()))
      expect(call?.top).toBe(zalo?.top)
      expect(call?.width).toBeCloseTo(zalo?.width ?? 0, 0)
      const footerEnd = () => visitorPage.locator('footer').evaluate((footer) => footer.getBoundingClientRect().bottom)
      await expect.poll(footerEnd).toBeLessThanOrEqual((await bar.boundingBox())?.y ?? 0)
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
  await page.getByRole('button', { name: 'Lưu trữ' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Lưu trữ' }).click()
  await expect(page.getByText('Sản phẩm đã lưu trữ chỉ có thể xem. Khôi phục để chỉnh sửa.')).toBeVisible()
  await visitorPage.goto(`/products/${slug}`)
  await expect(visitorPage.getByRole('heading', { level: 1, name: 'Không tìm thấy sản phẩm' })).toBeVisible()
  for (const path of [thumbnail, webp]) expect((await visitor.request.get(path)).status(), 'archived photos are private').toBe(404)
  expect((await crawl(visitorPage, `/products/${slug}`)).status).toBe(404)
  expect(await sitemap(visitorPage)).not.toContain(`/products/${slug}</loc>`)
  await visitor.close()
})

test('staff without catalog permissions cannot manage products', async ({ browser, adminPage: page }) => {
  const user = await createActivatedUser(page, browser, 'e2e-catalog')

  const context = await browser.newContext()
  const userPage = await context.newPage()
  await signIn(userPage, user.username, user.password)
  await expectDashboard(userPage)
  await expect(userPage.getByRole('link', { name: 'Sản phẩm' })).toHaveCount(0)
  await userPage.goto('/admin/products')
  await expect(userPage.getByTestId('permission-denied')).toBeVisible()
  await userPage.goto('/admin/site')
  await expect(userPage.getByTestId('permission-denied')).toBeVisible()
  await context.close()
})

test('changing a live product needs the permission to publish', async ({ browser, adminPage: page }) => {
  const suffix = randomUUID().slice(0, 8)
  const name = `Máy pha E2E ${suffix}`
  const photosTab = interpolate('Ảnh ({{count}})', { count: 1 })

  // A role that may edit product details, but neither publish nor manage photographs.
  const roleName = uniqueUsername('e2e-writer')
  await page.goto('/admin/roles/new')
  await page.getByLabel('Tên', { exact: true }).fill(roleName)
  await page.getByLabel('Sản phẩm (website): Xem', { exact: true }).check()
  await page.getByLabel('Sản phẩm (website): Sửa', { exact: true }).check()
  await page.getByRole('button', { name: 'Tạo vai trò' }).click()
  // Wait for the role to exist: /admin/roles/new itself must not satisfy this,
  // or navigating on would abort the create request.
  await expect(page.getByText('Đã tạo vai trò.')).toBeVisible()
  await expect(page).toHaveURL(/\/admin\/roles\/(?!new$)[^/]+$/)
  const user = await createActivatedUser(page, browser, 'e2e-writer')
  await page.goto(`/admin/users/${user.id}`)
  await page.getByRole('tab', { name: 'Vai trò & quyền trực tiếp' }).click()
  await page.getByLabel('Vai trò', { exact: true }).selectOption({ label: roleName })
  await page.getByRole('button', { name: 'Gán vai trò' }).click()
  await expect(page.getByText('Đã gán vai trò.')).toBeVisible()

  // The administrator publishes a product.
  await page.goto('/admin/products/new')
  await page.getByLabel('Tên sản phẩm', { exact: true }).fill(name)
  await page.getByLabel('Nhóm sản phẩm', { exact: true }).selectOption('espresso_machine')
  await page.getByLabel('Tình trạng', { exact: true }).selectOption('refurbished')
  await page.getByRole('button', { name: 'Tạo bản nháp' }).click()
  await expect(page.getByText('Đã tạo bản nháp. Hãy thêm ít nhất một ảnh trước khi hiển thị lên website.')).toBeVisible()
  const productPath = new URL(page.url()).pathname
  await page.getByLabel('Tệp ảnh', { exact: true }).setInputFiles({ name: 'machine.png', mimeType: 'image/png', buffer: testPng() })
  await page.getByRole('button', { name: 'Tải ảnh lên' }).click()
  await expect(page.getByText('Đã tải ảnh lên.')).toBeVisible()
  await page.getByRole('button', { name: 'Hiển thị lên website' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Hiển thị lên website' }).click()
  await expect(page.getByText('Đang hiển thị', { exact: true })).toBeVisible()

  // The writer may look, but the live product is read-only for them.
  const context = await browser.newContext()
  const writer = await context.newPage()
  await signIn(writer, user.username, user.password)
  await expectDashboard(writer)
  await writer.goto(productPath)
  await expect(
    writer.getByText('Sản phẩm đang hiển thị trên website. Thay đổi sẽ xuất hiện ngay, nên cần thêm quyền hiển thị sản phẩm.'),
  ).toBeVisible()
  await expect(writer.getByLabel('Tên sản phẩm', { exact: true })).toBeDisabled()
  await writer.getByRole('tab', { name: photosTab }).click()
  await expect(writer.getByLabel('Tệp ảnh', { exact: true })).toHaveCount(0)
  await check(writer, 'light-product-live-read-only')

  // Back in draft, details are editable again; photographs still are not.
  await page.goto(productPath)
  await page.getByRole('button', { name: 'Ngừng hiển thị' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Ngừng hiển thị' }).click()
  await expect(page.getByText('Bản nháp', { exact: true })).toBeVisible()
  await writer.goto(productPath)
  await expect(writer.getByLabel('Tên sản phẩm', { exact: true })).toBeEnabled()
  await expect(
    writer.getByText('Sản phẩm đang hiển thị trên website. Thay đổi sẽ xuất hiện ngay, nên cần thêm quyền hiển thị sản phẩm.'),
  ).toHaveCount(0)
  await writer.getByRole('tab', { name: photosTab }).click()
  await expect(writer.getByLabel('Tệp ảnh', { exact: true })).toHaveCount(0)
  await context.close()

  await page.goto(productPath)
  await page.getByRole('button', { name: 'Lưu trữ' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Lưu trữ' }).click()
  await expect(page.getByText('Sản phẩm đã lưu trữ chỉ có thể xem. Khôi phục để chỉnh sửa.')).toBeVisible()
})

// The opening hours (#143). In this file because its tests run one after another, and every one of them saves the same
// contact details.
const WEEKDAYS = ['Thứ hai', 'Thứ ba', 'Thứ tư', 'Thứ năm', 'Thứ sáu', 'Thứ bảy', 'Chủ nhật']
const DAY = ['07:00', '17:00'] as const
const SPLIT = [
  ['07:00', '11:30'],
  ['13:00', '22:00'],
] as const
const TYPICAL_TEXT = 'Thứ hai – Thứ năm: 07:00–17:00\nThứ sáu – Thứ bảy: 07:00–11:30, 13:00–22:00\nChủ nhật: Nghỉ'
const FULL_DAY = { opensAt: DAY[0], closesAt: DAY[1] }

/** What the contact page's first response says about the hours, once a save has reached it. */
async function expectPublicHours(page: Page, text: string | undefined) {
  await expect(async () => {
    const { html } = await crawl(page, '/contact')
    if (text === undefined) expect(html).not.toContain('Giờ làm việc')
    else expect(html).toContain(text)
  }).toPass({ timeout: 30_000 })
}

/** Runs `use` with contact details that start as `hours`, and puts the site's own back afterwards. */
async function withContact(page: Page, hours: Parameters<typeof saveContactAs>[1], use: () => Promise<void>) {
  const original = await publishedContact(page)
  try {
    await saveContactAs(page, { businessHoursChange: { case: 'clearBusinessHours', value: true } })
    if (Object.keys(hours).length > 0) await saveContactAs(page, { address: 'Địa chỉ thử nghiệm', ...hours })
    await openContactForm(page)
    await use()
  } finally {
    await restoreContact(page, original)
  }
}

/** Every day open 07:00–17:00, as a client sends it. */
const wholeWeek = () => ({
  businessHoursChange: {
    case: 'setBusinessSchedule' as const,
    value: { timeZone: 'Asia/Ho_Chi_Minh', days: WEEKDAYS.map((_, index) => ({ weekday: index + 1, open: true, intervals: [FULL_DAY] })) },
  },
})

test('staff set up the opening hours of a week and visitors read them', async ({ adminPage: page, browser }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await withContact(page, {}, async () => {
    const [monday, , , thursday, friday, saturday, sunday] = WEEKDAYS.map((name) => new DayRow(page, name)) as [
      DayRow,
      DayRow,
      DayRow,
      DayRow,
      DayRow,
      DayRow,
      DayRow,
    ]
    await expect(page.getByText('Giờ Việt Nam', { exact: true })).toBeVisible()
    await expect(page.getByText('Chưa thiết lập. Website không hiển thị giờ làm việc.')).toBeVisible()
    await check(page, 'light-site-hours-none')
    await page.getByRole('button', { name: 'Thiết lập lịch theo tuần' }).click()
    await expect(page.getByRole('radio', { checked: true })).toHaveCount(0)
    await check(page, 'light-site-hours-new')

    await monday.choose('Mở cửa')
    await monday.setInterval(1, ...DAY)
    await monday.action('Áp dụng cho cả tuần').click()
    await sunday.expectHours(DAY)
    await friday.setInterval(1, ...SPLIT[0])
    await friday.action('Thêm khoảng giờ').click()
    await expect(friday.time(2, 'mở cửa')).toBeFocused()
    await friday.setInterval(2, ...SPLIT[1])

    // Canceling the overwrite leaves the target as it was; accepting it changes the chosen day only.
    const copyFriday = async () => {
      await friday.action('Sao chép sang…').click()
      const dialog = page.getByRole('dialog', { name: 'Sao chép giờ của Thứ sáu' })
      await expect(dialog.getByText('07:00–11:30, 13:00–22:00')).toBeVisible()
      await dialog.getByRole('checkbox', { name: 'Thứ bảy' }).check()
      await check(page, 'light-site-hours-copy')
      await dialog.getByRole('button', { name: 'Sao chép', exact: true }).click()
    }
    const overwrite = page.getByRole('alertdialog', { name: 'Ghi đè giờ đã nhập?' })
    await copyFriday()
    await expect(overwrite).toContainText('Thứ bảy (07:00–17:00)')
    await check(page, 'light-site-hours-overwrite')
    await overwrite.getByRole('button', { name: 'Hủy' }).click()
    await saturday.expectHours(DAY)
    await copyFriday()
    await overwrite.getByRole('button', { name: 'Ghi đè' }).click()
    await saturday.expectHours(...SPLIT)
    await thursday.expectHours(DAY)
    await sunday.expectHours(DAY)
    // A copy has times of its own.
    await saturday.time(2, 'đóng cửa').fill('21:00')
    await saturday.time(2, 'đóng cửa').press('Tab')
    await friday.expectHours(...SPLIT)
    await saturday.time(2, 'đóng cửa').fill('22:00')
    await saturday.time(2, 'đóng cửa').press('Tab')
    await sunday.choose('Nghỉ')

    // Nothing of this is public before the save.
    expect((await publishedContact(page)).businessHours).toBe('')
    await saveContactForm(page)
    // The form knows its own save again: no reload is needed before the next one.
    await page.getByLabel('Địa chỉ', { exact: true }).fill('Địa chỉ sau lần lưu đầu')
    await saveContactForm(page)
    await expect(page.locator('nz-alert')).toHaveCount(0)
    expect((await publishedContact(page)).address).toBe('Địa chỉ sau lần lưu đầu')
    await page.reload()
    for (const name of WEEKDAYS.slice(0, 4)) await new DayRow(page, name).expectHours(DAY)
    await friday.expectHours(...SPLIT)
    await saturday.expectHours(...SPLIT)
    await sunday.expectHours()
    for (const width of [1440, 1280, 1279, 768, 640, 480, 414, 390, 360]) {
      await page.setViewportSize({ width, height: 900 })
      await check(page, `light-site-hours-${String(width)}`)
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(overflow, `no sideways scrolling at ${String(width)} px`).toBe(0)
      await saturday.expectReadableTimes()
    }

    await expectPublicHours(page, TYPICAL_TEXT)
    const visitor = await browser.newContext({ timezoneId: 'America/New_York', viewport: { width: 1440, height: 900 } })
    const visitorPage = await visitor.newPage()
    for (const width of [1440, 390]) {
      await visitorPage.setViewportSize({ width, height: 900 })
      await visitorPage.goto('/contact')
      await expect(visitorPage.getByRole('main').getByText('Thứ sáu – Thứ bảy: 07:00–11:30, 13:00–22:00')).toBeVisible()
      await check(visitorPage, `light-site-contact-hours-${String(width)}`)
    }
    await visitor.close()
  })
})

test('opening hours that overlap or pass midnight stay a draft with the mistake beside its day', async ({ adminPage: page }) => {
  await withContact(page, wholeWeek(), async () => {
    const wednesday = new DayRow(page, 'Thứ tư')
    await wednesday.setInterval(1, '07:00', '11:30')
    await wednesday.action('Thêm khoảng giờ').click()
    await wednesday.setInterval(2, '11:00', '17:00')
    await page.getByRole('button', { name: 'Lưu', exact: true }).click()
    await expect(wednesday.row.getByRole('alert')).toHaveText('Khoảng 07:00–11:30 và 11:00–17:00 chồng lên nhau.')
    await expect(wednesday.time(1, 'mở cửa')).toBeFocused()
    await expect(wednesday.time(1, 'mở cửa')).toHaveAccessibleDescription('Khoảng 07:00–11:30 và 11:00–17:00 chồng lên nhau.')
    await check(page, 'light-site-hours-overlap')

    await wednesday.setInterval(2, '22:00', '02:00')
    await expect(wednesday.row.getByRole('alert')).toContainText('Chưa hỗ trợ khoảng giờ qua nửa đêm.')
    await wednesday.setInterval(2, '25:00', '26:00')
    await expect(wednesday.row.getByRole('alert')).toContainText('“25:00” không phải giờ hợp lệ.')
    expect((await publishedContact(page)).businessHours).toBe('Thứ hai – Chủ nhật: 07:00–17:00')

    // Intervals that only touch are accepted.
    await wednesday.setInterval(2, '11:30', '17:00')
    await expect(wednesday.row.getByRole('alert')).toHaveCount(0)
    await saveContactForm(page)
    await page.reload()
    await wednesday.expectHours(['07:00', '11:30'], ['11:30', '17:00'])
  })
})

test('the opening hours can be set with the keyboard alone and by touch', async ({ adminPage: page, browser }) => {
  await withContact(page, wholeWeek(), async () => {
    const monday = new DayRow(page, 'Thứ hai')
    await monday.row.getByRole('radio', { name: 'Mở cửa, Thứ hai' }).focus()
    await page.keyboard.press('ArrowRight')
    await monday.expectHours()
    await page.keyboard.press('ArrowLeft')
    // The fields are back with the choice; Tab goes to them once they are on the page.
    await expect(monday.time(1, 'mở cửa')).toBeVisible()
    await page.keyboard.press('Tab')
    await expect(monday.time(1, 'mở cửa')).toBeFocused()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('0830')
    let saves = 0
    page.on('request', (request) => {
      if (request.url().endsWith('/UpdateSiteContact')) saves++
    })
    await page.keyboard.press('Enter')
    await expect(monday.time(1, 'mở cửa')).toHaveValue('08:30')
    await page.keyboard.press('Tab')
    await expect(monday.time(1, 'đóng cửa')).toBeFocused()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await expect(monday.time(2, 'mở cửa')).toBeFocused()
    await page.keyboard.type('18:00')
    await page.keyboard.press('Tab')
    await page.keyboard.type('20:00')
    await page.keyboard.press('Tab')
    await monday.expectHours(['08:30', '17:00'], ['18:00', '20:00'])
    expect(saves, 'Enter takes a time and does not save').toBe(0)

    // On a phone the times come from the panel, which has no "now": that is the device's time.
    const phone = await adminContext(browser, { hasTouch: true, viewport: { width: 390, height: 844 } })
    await openContactForm(phone.page)
    const tuesday = new DayRow(phone.page, 'Thứ ba')
    await tuesday.time(1, 'mở cửa').tap()
    const panel = phone.page.locator('.ant-picker-dropdown')
    await expect(panel).toBeInViewport({ ratio: 1 })
    await expect(panel.locator('.ant-picker-now')).toBeHidden()
    const [hours, minutes] = [panel.locator('.ant-picker-time-panel-column').nth(0), panel.locator('.ant-picker-time-panel-column').nth(1)]
    await hours.getByText('06', { exact: true }).tap()
    await minutes.getByText('15', { exact: true }).tap()
    await check(phone.page, 'light-site-hours-picker-390')
    await panel.getByRole('button').tap()
    await expect(panel).toHaveCount(0)
    await tuesday.expectHours(['06:15', '17:00'])
    await phone.context.close()
  })
})

test('a week saved from an older version is refused, and every device reads the same hours', async ({ adminPage: page, browser }) => {
  await withContact(page, wholeWeek(), async () => {
    const other = await adminContext(browser, { timezoneId: 'UTC' })
    await openContactForm(other.page)
    await new DayRow(other.page, 'Chủ nhật').choose('Nghỉ')

    // The first session, in the shop's time zone, saves split shifts for Friday.
    const local = await adminContext(browser, { timezoneId: 'Asia/Ho_Chi_Minh' })
    await openContactForm(local.page)
    const friday = new DayRow(local.page, 'Thứ sáu')
    await friday.setInterval(1, ...SPLIT[0])
    await friday.action('Thêm khoảng giờ').click()
    await friday.setInterval(2, ...SPLIT[1])
    await saveContactForm(local.page)
    await local.context.close()

    // The second one started from the version before: refused, with its draft still on screen.
    await other.page.getByRole('button', { name: 'Lưu', exact: true }).click()
    await expect(other.page.locator('vs-error-alert')).toBeInViewport({ ratio: 1 })
    await expect(other.page.locator('vs-error-alert')).toBeFocused()
    await new DayRow(other.page, 'Chủ nhật').expectHours()
    await check(other.page, 'light-site-hours-conflict')
    await other.page.reload()
    await new DayRow(other.page, 'Thứ sáu').expectHours(...SPLIT)
    await new DayRow(other.page, 'Chủ nhật').expectHours(DAY)

    // Saving from a device in UTC moves nothing.
    const monday = new DayRow(other.page, 'Thứ hai')
    await monday.expectHours(DAY)
    await new DayRow(other.page, 'Chủ nhật').choose('Nghỉ')
    await saveContactForm(other.page)
    await other.page.reload()
    await monday.expectHours(DAY)
    await other.context.close()
    await openContactForm(page)
    await new DayRow(page, 'Thứ hai').expectHours(DAY)
    await expectPublicHours(page, 'Thứ hai – Thứ năm: 07:00–17:00\nThứ sáu: 07:00–11:30, 13:00–22:00\nThứ bảy: 07:00–17:00\nChủ nhật: Nghỉ')
  })
})

test('the old text stays until staff replace it, and hours can be removed again', async ({ adminPage: page }) => {
  const legacy = 'Thứ hai đến thứ bảy, 8 giờ đến 17 giờ 30'
  await withContact(page, { businessHours: legacy }, async () => {
    await expect(page.getByText(legacy)).toBeVisible()
    await check(page, 'light-site-hours-text')
    await page.getByLabel('Địa chỉ', { exact: true }).fill('Địa chỉ thử nghiệm mới')
    await saveContactForm(page)
    const published = await publishedContact(page)
    expect(published).toMatchObject({ address: 'Địa chỉ thử nghiệm mới', businessHours: legacy })
    expect(published.businessSchedule).toBeUndefined()
    await expectPublicHours(page, legacy)

    // Closed all week is something visitors read; no hours at all is not.
    await page.getByRole('button', { name: 'Thay bằng lịch theo tuần' }).click()
    await expect(page.getByText(legacy)).toBeVisible()
    const monday = new DayRow(page, 'Thứ hai')
    await monday.choose('Nghỉ')
    await monday.action('Áp dụng cho cả tuần').click()
    await saveContactForm(page)
    await page.reload()
    for (const name of WEEKDAYS) await new DayRow(page, name).expectHours()
    await expect(page.getByText(legacy)).toHaveCount(0)
    await expectPublicHours(page, 'Thứ hai – Chủ nhật: Nghỉ')
    await page.goto('/contact')
    await check(page, 'light-site-contact-closed-week')

    await openContactForm(page)
    await page.getByRole('button', { name: 'Xóa giờ làm việc' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Xóa', exact: true }).click()
    await saveContactForm(page)
    await page.reload()
    await expect(page.getByText('Chưa thiết lập. Website không hiển thị giờ làm việc.')).toBeVisible()
    await expectPublicHours(page, undefined)
    await page.goto('/contact')
    await check(page, 'light-site-contact-no-hours')
  })
})
