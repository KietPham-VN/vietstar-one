import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Locator, type Page } from '@playwright/test'
import { expectPicture, open, test, type Tolerance } from './gallery'
import { expectSoundLayout, expectStill, expectVisibleFocus } from './layout'

// The approved examples of the reference gallery at the widths the application is reviewed at. The layout rules are the
// main check, on every example; a picture is taken only of the few regions whose look the rules cannot describe.
// What happens while real screens load or change pages is checked on the candidate stack: loading-layout.spec.ts (#117),
// route-feedback.spec.ts (#116), refetch-context.spec.ts (#118).

const WIDTHS = [390, 1024, 1363]
/** Both sides of the width where the leads change from cards to a table. */
const LEADS_WIDTHS = [390, 1024, 1279, 1280, 1363]
/** DESIGN.md "Point of sale": the smallest touch target. */
const TOUCH = 44

interface Example {
  readonly name: string
  readonly path: string
  readonly widths?: readonly number[]
  /** Brings the example into the state to look at. */
  readonly prepare?: (page: Page) => Promise<void>
  /** The part whose layout is checked: the page without the parts behind a dialog. */
  readonly region?: (page: Page) => Locator
  readonly minimumTarget?: number
  readonly picture?: Tolerance & { readonly widths: readonly number[]; readonly region?: (page: Page) => Locator }
}

const TEXT_EDGES = 'text on flat colours: room for the edges of a few letters, not for a control that moves'

const EXAMPLES: readonly Example[] = [
  { name: 'foundations', path: '/foundations' },
  {
    name: 'pos-controls',
    path: '/foundations',
    region: (page) => page.getByTestId('controls-pos'),
    minimumTarget: TOUCH,
    picture: { widths: [390, 1363], maxDiffPixels: 20, why: TEXT_EDGES },
  },
  { name: 'staff-list', path: '/staff-list' },
  {
    name: 'no-match',
    path: '/staff-list?q=khong-co',
    prepare: async (page) => {
      await expect(page.getByText('Không có sản phẩm phù hợp với bộ lọc')).toBeVisible()
    },
    picture: { widths: [390, 1363], region: (page) => page.locator('vs-panel'), maxDiffPixels: 20, why: TEXT_EDGES },
  },
  {
    name: 'form-errors-and-focus',
    path: '/staff-form',
    prepare: async (page) => {
      await page.getByRole('button', { name: 'Tạo sản phẩm' }).click()
      await expect(page.getByRole('alert')).toHaveCount(2)
      // With the keyboard, from the field before: a focus ring for the mouse alone would not count.
      await page.getByLabel('Nhóm sản phẩm').focus()
      await expectVisibleFocus(page.getByLabel(/^Giá tham khảo/), () => page.keyboard.press('Tab'))
    },
    picture: { widths: WIDTHS, region: (page) => page.locator('vs-panel'), maxDiffPixels: 30, why: TEXT_EDGES },
  },
  { name: 'staff-detail', path: '/staff-detail/p-01' },
  {
    name: 'confirm-dialog',
    path: '/staff-detail/p-01',
    prepare: async (page) => {
      await page.getByRole('button', { name: 'Lưu trữ' }).click()
      await expect(page.getByRole('alertdialog').getByRole('button', { name: 'Hủy' })).toBeFocused()
    },
    region: (page) => page.getByRole('alertdialog'),
    picture: { widths: [390, 1363], maxDiffPixels: 20, why: TEXT_EDGES },
  },
  { name: 'report', path: '/report' },
  {
    name: 'leads',
    path: '/leads',
    widths: LEADS_WIDTHS,
    prepare: async (page) => {
      const table = (page.viewportSize()?.width ?? 0) >= 1280
      await expect(page.getByRole('table', { name: 'Khách để lại số' })).toHaveCount(table ? 1 : 0)
      await expect(page.getByRole('list', { name: 'Khách để lại số' })).toHaveCount(table ? 0 : 1)
    },
    picture: { widths: WIDTHS, region: (page) => page.locator('vs-query-state'), maxDiffPixels: 30, why: TEXT_EDGES },
  },
  {
    name: 'states',
    path: '/states',
    prepare: async (page) => {
      // It shows only once a refresh takes a moment.
      await expect(page.getByTestId('state-refresh').getByText('Đang cập nhật…')).toBeVisible()
    },
  },
  {
    name: 'outdated-data',
    path: '/states',
    region: (page) => page.getByTestId('state-outdated'),
    picture: { widths: [390], maxDiffPixels: 20, why: TEXT_EDGES },
  },
  {
    name: 'pos-sheet',
    path: '/pos-sheet',
    prepare: async (page) => {
      await page.getByTestId('tile-i-1').click()
      await expect(page.getByRole('dialog')).toBeVisible()
    },
    region: (page) => page.getByRole('dialog'),
    minimumTarget: TOUCH,
    picture: { widths: [390, 1024], maxDiffPixels: 30, why: TEXT_EDGES },
  },
  { name: 'public-card', path: '/public-card' },
]

for (const { name, path, widths = WIDTHS, prepare, region, minimumTarget, picture } of EXAMPLES) {
  for (const width of widths) {
    test(`${name} at ${String(width)} px`, async ({ page }) => {
      await open(page, path, width)
      await prepare?.(page)
      const part = region?.(page) ?? page.locator('body')
      await expect(part).toBeVisible()
      await expectSoundLayout(part, `${name} at ${String(width)} px`, minimumTarget)
      if (picture?.widths.includes(width)) await expectPicture(picture.region?.(page) ?? part, `${name}-${String(width)}`, picture)
    })
  }
}

for (const width of WIDTHS) {
  test(`the title and the filters of a list stay while its rows change at ${String(width)} px`, async ({ page }) => {
    await open(page, '/staff-list', width)
    // On a phone the filters beside the search wait behind a button.
    if (width < 640) await page.getByRole('button', { name: 'Bộ lọc', exact: true }).click()
    const fixed = {
      title: page.getByRole('heading', { level: 1 }),
      action: page.getByRole('link', { name: 'Thêm sản phẩm' }),
      search: page.getByLabel('Tìm sản phẩm'),
      status: page.getByLabel('Trạng thái hiển thị'),
    }
    await expectStill(page, fixed, 'the next page', async () => {
      await page.getByRole('button', { name: 'Sau', exact: true }).click()
      await expect(page.getByText('5 sản phẩm trên trang này', { exact: true })).toBeVisible()
    })
    await expectStill(page, fixed, 'a filter that matches nothing', async () => {
      await page.getByLabel('Tìm sản phẩm').fill('khong-co')
      await page.keyboard.press('Enter')
      await expect(page.getByText('Không có sản phẩm phù hợp với bộ lọc')).toBeVisible()
    })
    await expectStill(page, fixed, 'without the filter', async () => {
      await page.getByRole('button', { name: 'Xóa bộ lọc' }).last().click()
      await expect(page.getByText('25 sản phẩm trên trang này', { exact: true })).toBeVisible()
    })
  })

  test(`a dialog opens and closes without moving the page behind it at ${String(width)} px`, async ({ page }) => {
    await open(page, '/staff-detail/p-01', width)
    const opener = page.locator('vs-page-header button')
    const fixed = { title: page.locator('h1'), opener, panel: page.locator('vs-panel') }
    await expectStill(page, fixed, 'the open dialog', async () => {
      await opener.click()
      await expect(page.getByRole('alertdialog')).toBeVisible()
    })
    await expectStill(page, fixed, 'the closed dialog', async () => {
      await page.keyboard.press('Escape')
      await expect(page.getByRole('alertdialog')).toHaveCount(0)
    })
    await expect(opener, 'the focus is back where it was').toBeFocused()
  })

  test(`the POS sheet stays in place once the item has its price at ${String(width)} px`, async ({ page }) => {
    await open(page, '/pos-sheet', width)
    await page.getByTestId('tile-i-1').click()
    const sheet = page.getByRole('dialog')
    // The price takes its line when the size is chosen, and the reason the item cannot be added yet leaves.
    await sheet.getByRole('button', { name: /^L / }).click()
    await sheet.getByText('Ít đường', { exact: true }).click()
    await expect(sheet.getByTestId('line-preview')).toBeVisible()
    await expect(sheet.locator('#add-item-reason')).toHaveCount(0)
    const more = sheet.getByRole('button', { name: 'Thêm một' })
    const fixed = { sheet, title: sheet.getByRole('heading').first(), more, cancel: sheet.getByRole('button', { name: 'Hủy' }) }
    await expectStill(page, fixed, 'two of them', () => more.click())
    await expectStill(page, fixed, 'a topping', () => sheet.getByText('Kem phô mai').click())
  })
}

/** The room between the top and the bottom edge of `box` and the texts in it, and how much of it is the box's own padding. */
const roomAround = (box: Locator) =>
  box.evaluate((element) => {
    const { top, bottom } = element.getBoundingClientRect()
    const { paddingTop, paddingBottom } = getComputedStyle(element)
    const texts = [...element.querySelectorAll('h1, h2, p')].map((text) => text.getBoundingClientRect())
    return {
      above: Math.min(...texts.map((text) => text.top)) - top,
      below: bottom - Math.max(...texts.map((text) => text.bottom)),
      padding: { above: Number.parseFloat(paddingTop), below: Number.parseFloat(paddingBottom) },
    }
  })

test('text has no margin of its own, so a heading has the same room above and below', async ({ page }) => {
  await open(page, '/foundations', 1363)
  const margins = await page.evaluate(() =>
    ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'ul', 'ol', 'dl', 'dd', 'legend', 'figure'].map((tag) => {
      const element = document.body.appendChild(document.createElement(tag))
      const { margin } = getComputedStyle(element)
      element.remove()
      return `${tag} ${margin}`
    }),
  )
  expect(margins.filter((margin) => !margin.endsWith(' 0px'))).toEqual([])
  const panel = await roomAround(page.getByTestId('foundations-text').locator('> div').first())
  // The line under the heading is the one pixel more.
  expect(panel.below - panel.above).toBe(1)

  await open(page, '/staff-detail/p-01', 1363)
  await page.locator('vs-page-header button').click()
  const { above, below, padding } = await roomAround(
    page
      .getByRole('alertdialog')
      .locator('div', { has: page.getByRole('heading') })
      .last(),
  )
  expect({ above, below }).toEqual(padding)

  // Without that margin a card's own spacing has to keep a one-line note off the field under it.
  await open(page, '/leads', 390)
  const note = await page.getByText('Máy xay G64').boundingBox()
  const zalo = await page.getByLabel('Zalo của Trần Văn Thử', { exact: true }).boundingBox()
  expect((zalo?.y ?? 0) - (note ? note.y + note.height : 0)).toBe(8)
})

test('a wrong value has a red border until it is right, and the focus still shows', async ({ page }) => {
  await open(page, '/staff-form', 1363)
  const look = (field: Locator) =>
    field.evaluate((element) => {
      const { borderColor, boxShadow, outlineStyle } = getComputedStyle(element)
      return { border: borderColor, ring: `${boxShadow} ${outlineStyle}` }
    })
  const fields = { input: page.getByLabel('Tên sản phẩm'), select: page.getByLabel('Nhóm sản phẩm'), textarea: page.getByLabel('Tóm tắt') }
  const right = { input: await look(fields.input), select: await look(fields.select), textarea: await look(fields.textarea) }
  const error = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement('i'))
    probe.style.color = 'var(--error)'
    const { color } = getComputedStyle(probe)
    probe.remove()
    return color
  })
  await fields.textarea.fill('a'.repeat(301))
  await page.getByRole('button', { name: 'Tạo sản phẩm' }).click()
  for (const [name, field] of Object.entries(fields)) {
    await expect(field, name).toHaveAttribute('aria-invalid', 'true')
    await expect(field, name).toHaveCSS('border-top-color', error)
    await field.focus()
    await expect.poll(async () => (await look(field)).ring, `${name}: the focus shows`).not.toBe(right[name as keyof typeof right].ring)
    await expect(field, name).toHaveCSS('border-top-color', error)
  }
  await fields.input.fill('Máy xay')
  await fields.select.selectOption({ index: 1 })
  await fields.textarea.fill('')
  await page.getByRole('heading', { level: 1 }).click()
  for (const [name, field] of Object.entries(fields)) {
    await expect.poll(() => look(field), name).toEqual(right[name as keyof typeof right])
  }
})

test('with reduced motion only what names a transition has one', async ({ page }) => {
  await open(page, '/pos-sheet', 1024)
  const plain = await page.evaluate(() => {
    const element = document.body.appendChild(document.createElement('div'))
    const { transitionProperty } = getComputedStyle(element)
    element.remove()
    return transitionProperty
  })
  expect(plain, 'an inherited font size reaches nested text at once').toBe('none')
  // Slower than any computer here: the sheet has its final size in its first frame, not once its text has grown.
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 })
  await page.getByTestId('tile-i-1').click()
  const sheet = page.getByRole('dialog')
  const heights = await sheet.evaluate(async (element) => {
    const seen = new Set<number>()
    for (let frame = 0; frame < 30; frame++) {
      seen.add(element.getBoundingClientRect().height)
      await new Promise(requestAnimationFrame)
    }
    return [...seen]
  })
  expect(heights).toHaveLength(1)
})

test('every animation of the stylesheets has its keyframes, once, and no keyframes are left over', () => {
  const folder = join(import.meta.dirname, '../../src/styles')
  const css = readdirSync(folder)
    .filter((file) => file.endsWith('.css'))
    .map((file) => readFileSync(join(folder, file), 'utf8'))
    .join('\n')
  const defined = [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map(([, name]) => name)
  // The application's own all start with vs-; a custom property (--…) is not a name.
  const used = [...css.matchAll(/\banimation(?:-name)?:([^;}]+)/g)].flatMap(([, value]) => value?.match(/(?<![\w-])vs-[\w-]+/g) ?? [])
  expect(new Set(used).size).toBeGreaterThan(0)
  expect(new Set(used)).toEqual(new Set(defined))
  expect(defined).toHaveLength(new Set(defined).size)
})
