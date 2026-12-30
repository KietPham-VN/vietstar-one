import { expect, type Locator, test } from '@playwright/test'
import { capture, check } from './a11y'

// Reproducible against both the SSR fixture stack and the real candidate.
test('storefront composition and navigation stay usable at every target width', { tag: '@website' }, async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  for (const width of [1920, 1440, 1280, 1024, 768, 390, 360]) {
    await page.setViewportSize({ width, height: 900 })
    const response = await page.goto('/')
    expect(response?.status()).toBe(200)
    await expect(page.locator('vs-root[ngh]')).toHaveCount(0)
    await expect(page.locator('h1')).toHaveCount(1)
    // A shelf with nothing published is left out: the candidate's catalog can be empty here, the SSR stub publishes a
    // grinder and no accessory. A shelf that is shown holds products.
    for (const [id, title] of [
      ['home-latest', 'Mới cập nhật'],
      ['home-accessories', 'Dụng cụ & phụ kiện pha chế'],
    ] as const) {
      const heading = page.locator(`#${id}`)
      if ((await heading.count()) === 0) continue
      await expect(heading).toHaveText(title)
      expect(await page.locator('vs-product-shelf').filter({ has: heading }).locator('vs-product-card').count()).toBeGreaterThan(0)
    }
    await expect(page.locator('vs-empty-state')).toHaveCount(0)
    await expect(page.locator('.category-link')).toHaveCount(6)
    if (width >= 1024) {
      const heroHeight = await page.locator('.storefront-hero').evaluate((element) => element.getBoundingClientRect().height)
      expect(heroHeight).toBeGreaterThanOrEqual(600)
    }
    expect(await page.locator('#home-title').evaluate((element) => getComputedStyle(element).fontSize)).toBe(
      width >= 1024 ? '40px' : '28px',
    )
    expect(await page.locator('#home-title + p').evaluate((element) => getComputedStyle(element).fontSize)).toBe('18px')
    expect(
      await page
        .locator('.category-link svg')
        .first()
        .evaluate((element) => element.getBoundingClientRect().width),
    ).toBe(24)
    expect(
      await page
        .getByRole('link', { name: 'Khám phá sản phẩm', exact: true })
        .evaluate((element) => element.getBoundingClientRect().height),
    ).toBe(48)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(
      await page.locator('img[fetchpriority="high"]').evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0),
    ).toBe(true)
    expect(await page.locator('vs-product-shelf').first().locator('vs-product-card').count()).toBeLessThanOrEqual(4)
    const counter = page.locator('img[src="/images/storefront/takeaway-cart.webp"]')
    await counter.scrollIntoViewIfNeeded()
    await expect.poll(() => counter.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true)
    await page.evaluate(() => {
      window.scrollTo(0, 0)
    })
    await capture(page, `storefront-${width}`)
    if (width === 1440 || width === 390) await check(page, `storefront-a11y-${width}`)
  }
  await page.locator('.category-link').filter({ hasText: 'Máy xay cà phê' }).click()
  await expect(page).toHaveURL(/\/products\?category=grinder$/)
  await expect(page.getByRole('heading', { name: 'Danh mục sản phẩm', exact: true })).toBeVisible()
  await expect(page.getByLabel('Nhóm sản phẩm', { exact: true })).toHaveValue('grinder')
  await page.goto('/')
  await page.getByRole('link', { name: 'Khám phá sản phẩm', exact: true }).click()
  await expect(page).toHaveURL(/\/products$/)
  await page.goto('/')
  await page.getByRole('link', { name: 'Liên hệ tư vấn', exact: true }).first().click()
  await expect(page).toHaveURL(/\/contact$/)
  expect(errors).toEqual([])
})

test('storefront hero adapts to landscape and portrait screen proportions', { tag: '@website' }, async ({ page }) => {
  for (const viewport of [
    { width: 2560, height: 1080 },
    { width: 2560, height: 1440 },
    { width: 1920, height: 1200 },
    { width: 1920, height: 1080 },
    { width: 1366, height: 768 },
    { width: 1024, height: 768 },
    { width: 1024, height: 1366 },
    { width: 768, height: 1024 },
    { width: 844, height: 390 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport)
    await page.goto('/')
    await expect(page.locator('vs-root[ngh]')).toHaveCount(0)
    // The first section after the introduction (product shelves may be absent while nothing is published).
    const featured = await page.locator('#home-lines').boundingBox()
    expect(featured?.y).toBeGreaterThanOrEqual(viewport.height)
    const geometry = await page.locator('.storefront-hero').evaluate((hero) => {
      const text = hero.querySelector('.storefront-hero__layout > div')?.getBoundingClientRect()
      const image = hero.querySelector('img')?.getBoundingClientRect()
      if (!text || !image) throw new Error('Missing hero content')
      return {
        height: hero.getBoundingClientRect().height,
        textBottom: text.bottom,
        imageTop: image.top,
        textRight: text.right,
        imageLeft: image.left,
        imageWidth: image.width,
        overflow: document.documentElement.scrollWidth > innerWidth,
      }
    })
    expect(geometry.overflow).toBe(false)
    if (viewport.width >= 768 && viewport.width >= viewport.height) {
      expect(geometry.imageLeft).toBeGreaterThanOrEqual(geometry.textRight)
      if (viewport.width >= 1024) expect(geometry.height).toBeGreaterThanOrEqual((viewport.height * 2) / 3)
    } else {
      expect(geometry.imageTop).toBeGreaterThan(geometry.textBottom)
      expect(geometry.imageWidth).toBeLessThanOrEqual(640)
    }
    await capture(page, `storefront-ratio-${viewport.width}x${viewport.height}`)
  }
})

test(
  'on a phone the catalog starts with one row to search, and every footer link takes a finger',
  { tag: '@website' },
  async ({ page }) => {
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 844 })
      await page.goto('/products?q=khong-co-san-pham-nay')
      await expect(page.locator('vs-root[ngh]')).toHaveCount(0)
      const top = async (locator: Locator) => (await locator.boundingBox())?.y ?? -1
      const search = await top(page.getByLabel('Tìm theo tên, thương hiệu hoặc model'))
      expect(await top(page.getByRole('button', { name: 'Tìm kiếm' }))).toBe(search)
      const category = await top(page.getByLabel('Nhóm sản phẩm'))
      expect(category).toBeGreaterThan(search)
      expect(await top(page.getByLabel('Tình trạng'))).toBe(category)
      await expect(page.getByRole('link', { name: 'Hỏi Vietstar' })).toBeVisible()
      const heights = await page
        .locator('footer a:visible')
        .evaluateAll((links) => links.map((link) => link.getBoundingClientRect().height))
      expect(Math.min(...heights)).toBeGreaterThanOrEqual(44)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    }
  },
)
