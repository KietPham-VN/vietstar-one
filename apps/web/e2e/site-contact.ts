import { create, fromBinary, type MessageInitShape, toBinary } from '@bufbuild/protobuf'
import type { Locator, Page } from '@playwright/test'
import type { SiteContact } from '@vietstar/api-client/catalog'
import { GetSiteContactResponseSchema, PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { SiteSettingsService, UpdateSiteContactRequestSchema } from '@vietstar/api-client/catalog/site'
import { frame } from './held-rpc'
import { expect } from './support'

/** The contact details as every visitor's browser gets them. */
export async function publishedContact(page: Page): Promise<SiteContact> {
  const response = await page.request.post(`/${PublicCatalogService.typeName}/GetSiteContact`, {
    headers: { 'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1', origin: new URL(page.url()).origin },
    data: frame(0, new Uint8Array()),
  })
  const body = await response.body()
  const { contact } = fromBinary(GetSiteContactResponseSchema, body.subarray(5, 5 + body.readUInt32BE(1)))
  if (!contact) throw new Error('no contact details in the answer')
  return contact
}

export async function openContactForm(page: Page): Promise<void> {
  await page.goto('/admin/site')
  await expect(page.getByLabel('Điện thoại', { exact: true })).toBeEditable()
}

export async function saveContactForm(page: Page): Promise<void> {
  // The message of the save before stays for a few seconds: this save is known by a message of its own.
  await expect(page.getByText('Đã lưu thông tin liên hệ.')).toHaveCount(0)
  await page.getByRole('button', { name: 'Lưu', exact: true }).click()
  await expect(page.getByText('Đã lưu thông tin liên hệ.')).toBeVisible()
}

/**
 * Saves the form, but with the fields of `change` in place of its own: what a client sends that is not this
 * application, such as a release that knows the hours as free text only.
 */
export async function saveContactAs(page: Page, change: MessageInitShape<typeof UpdateSiteContactRequestSchema>): Promise<void> {
  const url = `**/${SiteSettingsService.typeName}/UpdateSiteContact`
  await openContactForm(page)
  await page.route(url, async (route) => {
    const sent = fromBinary(UpdateSiteContactRequestSchema, route.request().postDataBuffer()?.subarray(5) ?? new Uint8Array())
    const request = create(UpdateSiteContactRequestSchema, { ...change, expectedVersion: sent.expectedVersion })
    await route.continue({ postData: frame(0, toBinary(UpdateSiteContactRequestSchema, request)) })
  })
  await saveContactForm(page)
  await page.unroute(url)
}

/** Puts back what `publishedContact` returned. */
export async function restoreContact(page: Page, contact: SiteContact): Promise<void> {
  const { companyName, phone, email, address, businessHours, mapUrl, zaloPhone, businessSchedule } = contact
  // First without any hours: a stored week does not give way to a text.
  await saveContactAs(page, { businessHoursChange: { case: 'clearBusinessHours', value: true } })
  await saveContactAs(page, {
    ...{ companyName, phone, email, address, businessHours, mapUrl, zaloPhone },
    businessHoursChange: businessSchedule ? { case: 'setBusinessSchedule', value: businessSchedule } : undefined,
  })
}

/** One weekday of the opening hours in the contact form. */
export class DayRow {
  readonly row: Locator

  constructor(
    page: Page,
    readonly name: string,
  ) {
    this.row = page.getByRole('group', { name, exact: true })
  }

  choose(choice: 'Mở cửa' | 'Nghỉ'): Promise<void> {
    return this.row.getByRole('radio', { name: `${choice}, ${this.name}` }).check()
  }

  time(interval: number, end: 'mở cửa' | 'đóng cửa'): Locator {
    return this.row.getByLabel(`Giờ ${end}, khoảng ${String(interval)}, ${this.name}`)
  }

  async setInterval(interval: number, opensAt: string, closesAt: string): Promise<void> {
    await this.time(interval, 'mở cửa').fill(opensAt)
    await this.time(interval, 'mở cửa').press('Tab')
    await this.time(interval, 'đóng cửa').fill(closesAt)
    await this.time(interval, 'đóng cửa').press('Tab')
  }

  action(name: 'Thêm khoảng giờ' | 'Áp dụng cho cả tuần' | 'Sao chép sang…'): Locator {
    return this.row.getByRole('button', { name })
  }

  /** Every time fits its field, and nothing lies over the fields' labels. */
  async expectReadableTimes(): Promise<void> {
    for (const field of await this.row.getByRole('textbox').all()) {
      const [room, text] = await field.evaluate((input) => [input.clientWidth, input.scrollWidth] as const)
      // An input reports at least its own width as the width of its text: narrower than the text, it reports more.
      expect(room, 'room for the time').toBeGreaterThanOrEqual(text)
    }
    const covered = await this.row.locator('label[for]').evaluateAll((labels) =>
      labels
        .filter((label) => {
          label.scrollIntoView({ block: 'center' })
          const { right, top, height } = label.getBoundingClientRect()
          const above = document.elementFromPoint(right - 2, top + height / 2)
          return !above || !(label.contains(above) || above.contains(label))
        })
        .map((label) => label.textContent.trim()),
    )
    expect(covered, 'labels under something else').toEqual([])
  }

  /** The day is open for exactly these intervals, or closed without any. */
  async expectHours(...intervals: readonly (readonly [opensAt: string, closesAt: string])[]): Promise<void> {
    await expect(this.row.getByRole('radio', { name: intervals.length > 0 ? /^Mở cửa/ : /^Nghỉ/ })).toBeChecked()
    await expect(this.row.getByRole('textbox')).toHaveCount(intervals.length * 2)
    for (const [index, [opensAt, closesAt]] of intervals.entries()) {
      await expect(this.time(index + 1, 'mở cửa')).toHaveValue(opensAt)
      await expect(this.time(index + 1, 'đóng cửa')).toHaveValue(closesAt)
    }
  }
}
