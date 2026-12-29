import type { MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { type SiteContactSchema, Weekday } from '@vietstar/api-client/catalog'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { SiteSettingsService, type UpdateSiteContactRequest } from '@vietstar/api-client/catalog/site'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { SystemService } from '@vietstar/api-client/system'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  alertDialog,
  allByText,
  byText,
  checkboxNamed,
  click,
  currentUser,
  fieldByLabel,
  findBy,
  hasText,
  PRELOAD_TIMEOUT_MS,
  preloadApp,
  type RenderedApp,
  renderApp,
  texts,
  type,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const WEEK_REST = 'Thứ ba, Thứ tư, Thứ năm, Thứ sáu, Thứ bảy, Chủ nhật'

type Contact = MessageInitShape<typeof SiteContactSchema>

const week = (hours: (weekday: Weekday) => [string, string][]): Contact['businessSchedule'] => ({
  timeZone: 'Asia/Ho_Chi_Minh',
  days: [1, 2, 3, 4, 5, 6, 7].map((weekday: Weekday) => {
    const intervals = hours(weekday).map(([opensAt, closesAt]) => ({ opensAt, closesAt }))
    return { weekday, open: intervals.length > 0, intervals }
  }),
})

/** What the server answers for the text: the old one, the text of a schedule, or none. */
const savedText = ({ businessHours, businessHoursChange }: UpdateSiteContactRequest) => {
  if (businessHoursChange.case === undefined) return businessHours
  return businessHoursChange.case === 'setBusinessSchedule' ? 'theo tuần' : ''
}

async function open(contact: Contact, refuse?: () => ConnectError | undefined) {
  let stored: Contact = { version: 3n, ...contact }
  const requests: UpdateSiteContactRequest[] = []
  const app = await renderApp('/admin/site', (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser([P.siteUpdate]) })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    router.service(PublicCatalogService, { getSiteContact: () => ({ contact: stored }) })
    router.service(SiteSettingsService, {
      updateSiteContact: (request) => {
        requests.push(request)
        const refused = refuse?.()
        if (refused) throw refused
        const change = request.businessHoursChange
        stored = {
          ...stored,
          address: request.address,
          version: request.expectedVersion + 1n,
          businessHours: savedText(request),
          businessSchedule: change.case === 'setBusinessSchedule' ? change.value : undefined,
        }
        return { contact: stored }
      },
    })
  })
  await findBy(app, () => byText(app.root, 'h3', 'Giờ làm việc'))
  return { app, requests }
}

const day = (app: RenderedApp, name: string): HTMLElement => {
  const row = [...app.root.querySelectorAll<HTMLElement>('vs-business-day-row')].find((found) => texts(found, 'p')[0] === name)
  if (!row) throw new Error(`no row for ${name}`)
  return row
}
const choose = (app: RenderedApp, name: string, choice: 'Mở cửa' | 'Nghỉ') => {
  const label = byText(day(app, name), 'label', `${choice}, ${name}`)
  return click(app, label.querySelector('input') ?? label)
}
const time = (app: RenderedApp, name: string, index: number, end: 'mở cửa' | 'đóng cửa') =>
  fieldByLabel(day(app, name), `Giờ ${end}, khoảng ${index}, ${name}`) as HTMLInputElement
async function enter(app: RenderedApp, field: HTMLInputElement, value: string): Promise<void> {
  field.focus()
  await type(app, field, value)
  field.blur()
  await app.stable()
}
async function setInterval(app: RenderedApp, name: string, index: number, opensAt: string, closesAt: string): Promise<void> {
  await enter(app, time(app, name, index, 'mở cửa'), opensAt)
  await enter(app, time(app, name, index, 'đóng cửa'), closesAt)
}
const button = (root: ParentNode, name: string | RegExp) => byText(root, 'button', name)
const save = (app: RenderedApp) => click(app, button(app.root, 'Lưu'))
const shown = (app: RenderedApp, name: string) =>
  [...day(app, name).querySelectorAll('input')].filter((input) => input.type === 'text').map((input) => input.value)
const sentDays = (request: UpdateSiteContactRequest | undefined) => {
  const change = request?.businessHoursChange
  if (change?.case !== 'setBusinessSchedule') throw new Error(`no schedule was sent: ${String(change?.case)}`)
  return change.value.days.map(({ open: isOpen, intervals }) =>
    isOpen ? intervals.map(({ opensAt, closesAt }) => `${opensAt}–${closesAt}`).join(', ') : 'Nghỉ',
  )
}

describe('opening hours of the website', () => {
  it('sets up a week: one day for the whole week, split shifts for two days, Sunday closed', async () => {
    const { app, requests } = await open({})
    expect(hasText(app.root, 'Múi giờ · Asia/Ho_Chi_Minh (UTC+7)')).toBe(true)
    expect(hasText(app.root, 'Chưa thiết lập. Website không hiển thị giờ làm việc.')).toBe(true)
    await click(app, button(app.root, 'Thiết lập lịch theo tuần'))
    // Nothing is filled in for the user, and nothing says the shop is open or closed.
    expect(app.root.querySelectorAll('vs-business-day-row')).toHaveLength(7)
    expect(app.root.querySelectorAll('vs-business-day-row input:checked')).toHaveLength(0)
    expect(app.root.querySelectorAll('vs-business-day-row vs-time-picker')).toHaveLength(0)

    await choose(app, 'Thứ hai', 'Mở cửa')
    expect(shown(app, 'Thứ hai')).toEqual(['', ''])
    await setInterval(app, 'Thứ hai', 1, '07:00', '17:00')
    await click(app, button(day(app, 'Thứ hai'), 'Áp dụng cho cả tuần, từ Thứ hai'))
    // Days nobody has set are filled without a question.
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect(shown(app, 'Chủ nhật')).toEqual(['07:00', '17:00'])

    await setInterval(app, 'Thứ sáu', 1, '07:00', '11:30')
    await click(app, button(day(app, 'Thứ sáu'), 'Thêm khoảng giờ, Thứ sáu'))
    expect(document.activeElement).toBe(time(app, 'Thứ sáu', 2, 'mở cửa'))
    await setInterval(app, 'Thứ sáu', 2, '13:00', '22:00')
    await click(app, button(day(app, 'Thứ sáu'), 'Sao chép sang…, từ Thứ sáu'))
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]') ?? document.body
    expect(hasText(dialog, 'Sao chép giờ của Thứ sáu')).toBe(true)
    expect(hasText(dialog, '07:00–11:30, 13:00–22:00')).toBe(true)
    expect(allByText(dialog, 'label[nz-checkbox]', 'Thứ sáu')).toHaveLength(0)
    await click(app, checkboxNamed(dialog, 'Thứ bảy'))
    await click(app, button(dialog, 'Sao chép'))
    expect(hasText(alertDialog(), 'Thứ bảy (07:00–17:00)')).toBe(true)
    await click(app, button(alertDialog(), 'Ghi đè'))
    expect(shown(app, 'Thứ bảy')).toEqual(['07:00', '11:30', '13:00', '22:00'])
    expect(shown(app, 'Thứ năm')).toEqual(['07:00', '17:00'])
    await choose(app, 'Chủ nhật', 'Nghỉ')
    expect(shown(app, 'Chủ nhật')).toEqual([])

    expect(requests).toHaveLength(0)
    await save(app)
    await findBy(app, () => {
      expect(requests).toHaveLength(1)
    })
    const daily = '07:00–17:00'
    const split = '07:00–11:30, 13:00–22:00'
    expect(sentDays(requests[0])).toEqual([daily, daily, daily, daily, split, split, 'Nghỉ'])
    expect(requests[0]?.expectedVersion).toBe(3n)
  })

  it('changes nothing when overwriting is canceled, and keeps the source when a copy is edited', async () => {
    const { app } = await open({
      businessHours: 'x',
      businessSchedule: week((weekday) => (weekday === Weekday.TUESDAY ? [['08:00', '12:00']] : [['07:00', '17:00']])),
    })
    await click(app, button(day(app, 'Thứ hai'), 'Áp dụng cho cả tuần, từ Thứ hai'))
    expect(hasText(alertDialog(), 'Thứ ba (08:00–12:00)')).toBe(true)
    await click(app, button(alertDialog(), 'Hủy'))
    expect(shown(app, 'Thứ ba')).toEqual(['08:00', '12:00'])

    await click(app, button(day(app, 'Thứ hai'), 'Áp dụng cho cả tuần, từ Thứ hai'))
    await click(app, button(alertDialog(), 'Ghi đè'))
    expect(shown(app, 'Thứ ba')).toEqual(['07:00', '17:00'])
    await enter(app, time(app, 'Thứ ba', 1, 'mở cửa'), '09:00')
    expect(shown(app, 'Thứ ba')).toEqual(['09:00', '17:00'])
    expect(shown(app, 'Thứ hai')).toEqual(['07:00', '17:00'])
    expect(shown(app, 'Thứ tư')).toEqual(['07:00', '17:00'])
  })

  it('asks for a day before copying, and does not copy a day with a mistake', async () => {
    const { app } = await open({ businessHours: 'x', businessSchedule: week(() => [['07:00', '17:00']]) })
    await click(app, button(day(app, 'Thứ hai'), 'Sao chép sang…, từ Thứ hai'))
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]') ?? document.body
    await click(app, button(dialog, 'Sao chép'))
    expect(hasText(dialog, 'Chọn ít nhất một ngày.')).toBe(true)
    await click(app, checkboxNamed(dialog, 'Thứ ba'))
    expect(hasText(dialog, 'Chọn ít nhất một ngày.')).toBe(false)
    await click(app, checkboxNamed(dialog, 'Thứ ba'))
    await click(app, button(dialog, 'Hủy'))
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    await enter(app, time(app, 'Thứ hai', 1, 'đóng cửa'), '')
    await click(app, button(day(app, 'Thứ hai'), 'Sao chép sang…, từ Thứ hai'))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await click(app, button(day(app, 'Thứ hai'), 'Áp dụng cho cả tuần, từ Thứ hai'))
    expect(shown(app, 'Thứ ba')).toEqual(['07:00', '17:00'])
    expect(texts(day(app, 'Thứ hai'), '[role="alert"]')).toEqual(['Nhập đủ giờ mở cửa và giờ đóng cửa.'])
  })

  it('shows a mistake at its day, keeps the draft and sends nothing until it is corrected', async () => {
    const { app, requests } = await open({ businessHours: 'x', businessSchedule: week(() => [['07:00', '11:30']]) })
    await click(app, button(day(app, 'Thứ tư'), 'Thêm khoảng giờ, Thứ tư'))
    await setInterval(app, 'Thứ tư', 2, '11:00', '17:00')
    await save(app)
    const message = 'Khoảng 07:00–11:30 và 11:00–17:00 chồng lên nhau.'
    expect(texts(app.root, 'vs-business-day-row [role="alert"]')).toEqual([message])
    const first = time(app, 'Thứ tư', 1, 'mở cửa')
    expect(first.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(first.getAttribute('aria-describedby') ?? '')?.textContent.trim()).toBe(message)
    await findBy(app, () => {
      expect(document.activeElement).toBe(first)
    })
    expect(shown(app, 'Thứ tư')).toEqual(['07:00', '11:30', '11:00', '17:00'])
    expect(requests).toHaveLength(0)

    // Adjacent intervals are no overlap.
    await enter(app, time(app, 'Thứ tư', 2, 'mở cửa'), '11:30')
    expect(texts(app.root, 'vs-business-day-row [role="alert"]')).toEqual([])
    await save(app)
    await findBy(app, () => {
      expect(requests).toHaveLength(1)
    })
    expect(sentDays(requests[0])[2]).toBe('07:00–11:30, 11:30–17:00')
  })

  it('refuses a week with a day nobody chose, at the first such day', async () => {
    const { app, requests } = await open({})
    await click(app, button(app.root, 'Thiết lập lịch theo tuần'))
    await choose(app, 'Thứ hai', 'Nghỉ')
    await save(app)
    expect(texts(day(app, 'Thứ hai'), '[role="alert"]')).toEqual([])
    expect(texts(day(app, 'Thứ ba'), '[role="alert"]')).toEqual(['Chọn Mở cửa hoặc Nghỉ.'])
    await findBy(app, () => {
      expect(day(app, 'Thứ ba').contains(document.activeElement)).toBe(true)
    })
    expect(requests).toHaveLength(0)
    await click(app, button(app.root, 'Bỏ lịch này'))
    expect(hasText(app.root, 'Chưa thiết lập.')).toBe(true)
  })

  it('removes an interval, and brings the hours of a day back when it opens again', async () => {
    const split: [string, string][] = [
      ['07:00', '11:30'],
      ['13:00', '22:00'],
    ]
    const { app } = await open({ businessHours: 'x', businessSchedule: week(() => split) })
    await click(app, button(day(app, 'Thứ ba'), 'Bỏ khoảng 1, Thứ ba'))
    expect(shown(app, 'Thứ ba')).toEqual(['13:00', '22:00'])
    expect(allByText(day(app, 'Thứ ba'), 'button', /^Bỏ khoảng/)).toHaveLength(0)
    await choose(app, 'Thứ ba', 'Nghỉ')
    expect(shown(app, 'Thứ ba')).toEqual([])
    await choose(app, 'Thứ ba', 'Mở cửa')
    expect(shown(app, 'Thứ ba')).toEqual(['13:00', '22:00'])
  })

  it('keeps the old text through another edit, then replaces it only on request', async () => {
    const legacy = 'Thứ hai – Thứ bảy: 8:00 – 17:30'
    const { app, requests } = await open({ address: 'Cũ', businessHours: legacy })
    expect(hasText(app.root, legacy)).toBe(true)
    await type(app, fieldByLabel(app.root, 'Địa chỉ'), 'Mới')
    await save(app)
    await findBy(app, () => {
      expect(requests).toHaveLength(1)
    })
    expect(requests[0]?.businessHours).toBe(legacy)
    expect(requests[0]?.businessHoursChange.case).toBeUndefined()

    await click(app, button(app.root, 'Thay bằng lịch theo tuần'))
    // What the website shows stays in sight, and one button goes back to it.
    expect(hasText(app.root, legacy)).toBe(true)
    await click(app, button(app.root, 'Giữ giờ đang hiển thị'))
    expect(app.root.querySelector('vs-business-day-row')).toBeNull()

    await click(app, button(app.root, 'Thay bằng lịch theo tuần'))
    await choose(app, 'Thứ hai', 'Nghỉ')
    await click(app, button(day(app, 'Thứ hai'), 'Áp dụng cho cả tuần, từ Thứ hai'))
    const status = () => app.root.querySelector('vs-business-hours-editor > [role="status"]')?.textContent.trim()
    expect(status()).toBe(`Đã sao chép giờ của Thứ hai sang ${WEEK_REST}. Bấm “Lưu” để cập nhật website.`)
    await save(app)
    await findBy(app, () => {
      expect(requests).toHaveLength(2)
    })
    expect(sentDays(requests[1])).toEqual(Array.from({ length: 7 }, () => 'Nghỉ'))
    await findBy(app, () => {
      expect(hasText(app.root, legacy)).toBe(false)
      expect(status()).toBe('')
    })
  })

  it('removes the hours only after a confirmation and the save', async () => {
    const { app, requests } = await open({ businessHours: 'x', businessSchedule: week(() => []) })
    await click(app, button(app.root, 'Xóa giờ làm việc'))
    await click(app, button(alertDialog(), 'Hủy'))
    expect(app.root.querySelectorAll('vs-business-day-row')).toHaveLength(7)
    await click(app, button(app.root, 'Xóa giờ làm việc'))
    await click(app, button(alertDialog(), 'Xóa'))
    expect(hasText(app.root, 'Giờ làm việc sẽ không còn hiển thị trên website sau khi bạn lưu.')).toBe(true)
    expect(requests).toHaveLength(0)
    await save(app)
    await findBy(app, () => {
      expect(requests).toHaveLength(1)
    })
    expect(requests[0]?.businessHoursChange).toEqual({ case: 'clearBusinessHours', value: true })
    await findBy(app, () => {
      expect(hasText(app.root, 'Chưa thiết lập.')).toBe(true)
    })
  })

  it('keeps the draft when someone else saved first', async () => {
    const { app } = await open(
      { businessHours: 'x', businessSchedule: week(() => [['07:00', '17:00']]) },
      () => new ConnectError('stale', Code.Aborted),
    )
    await choose(app, 'Chủ nhật', 'Nghỉ')
    await save(app)
    await findBy(app, () => {
      expect(app.root.querySelector('vs-error-alert')).not.toBeNull()
    })
    expect(shown(app, 'Chủ nhật')).toEqual([])
    expect(shown(app, 'Thứ bảy')).toEqual(['07:00', '17:00'])
  })
})
