import type { MessageInitShape } from '@bufbuild/protobuf'
import { By } from '@angular/platform-browser'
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
  gate,
  hasText,
  PRELOAD_TIMEOUT_MS,
  preloadApp,
  type RenderedApp,
  renderApp,
  texts,
  type,
  whileHeld,
} from '../../../../testing/render-app'
import { emptyWeek, type HoursDraft, type IntervalDraft } from '../../../core/catalog/business-hours'
import { P } from '../../../core/identity/permissions'
import { BusinessHoursEditor } from './business-hours-editor'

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

/** The week as the server keeps it: each day's intervals in time order. */
const savedSchedule = ({ businessHoursChange: change }: UpdateSiteContactRequest): Contact['businessSchedule'] =>
  change.case === 'setBusinessSchedule'
    ? {
        timeZone: change.value.timeZone,
        days: change.value.days.map((day) => ({
          ...day,
          intervals: [...day.intervals].sort((a, b) => a.opensAt.localeCompare(b.opensAt)),
        })),
      }
    : undefined

type Answer = () => Promise<void> | void

/** `answer` and `read` run before the server answers a save and a read of the details. */
async function open(contact: Contact, answer: Answer = () => undefined, read: Answer = () => undefined) {
  let stored = { version: 3n, ...contact }
  const requests: UpdateSiteContactRequest[] = []
  const app = await renderApp('/admin/site', (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser([P.siteUpdate]) })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    router.service(PublicCatalogService, {
      getSiteContact: async () => {
        await read()
        return { contact: stored }
      },
    })
    router.service(SiteSettingsService, {
      updateSiteContact: async (request) => {
        requests.push(request)
        await answer()
        if (request.expectedVersion !== stored.version) throw new ConnectError('stale', Code.Aborted)
        const { companyName, phone, email, address, mapUrl, zaloPhone } = request
        stored = {
          ...{ companyName, phone, email, address, mapUrl, zaloPhone },
          version: stored.version + 1n,
          businessHours: savedText(request),
          businessSchedule: savedSchedule(request),
        }
        return { contact: stored }
      },
    })
  })
  await findBy(app, () => byText(app.root, 'h3', 'Giờ làm việc'))
  /** Someone else saves another address. */
  const saveElsewhere = (address: string) => {
    stored = { ...stored, address, version: stored.version + 1n }
  }
  return { app, requests, saveElsewhere }
}

const day = (app: RenderedApp, name: string): HTMLElement => {
  const row = [...app.root.querySelectorAll<HTMLElement>('vs-business-day-row')].find((found) => texts(found, 'p')[0] === name)
  if (!row) throw new Error(`no row for ${name}`)
  return row
}
const choose = (app: RenderedApp, name: string, choice: 'Mở cửa' | 'Nghỉ') => {
  return click(app, byText(day(app, name), 'input[type="radio"]', `${choice}, ${name}`))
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
/** Edits another field and saves, without a reload in between: what the save before it left behind must not be in the way. */
async function saveAgain(app: RenderedApp, requests: UpdateSiteContactRequest[], address: string): Promise<void> {
  const sent = requests.length
  expect(texts(app.root, 'vs-changed-elsewhere-alert')).toEqual([''])
  await type(app, fieldByLabel(app.root, 'Địa chỉ'), address)
  await save(app)
  await findBy(app, () => {
    expect(requests).toHaveLength(sent + 1)
  })
  expect(requests[sent]).toMatchObject({ address, expectedVersion: (requests[sent - 1]?.expectedVersion ?? 0n) + 1n })
  expect(texts(app.root, 'vs-changed-elsewhere-alert')).toEqual([''])
  expect(app.root.querySelector('vs-error-alert')).toBeNull()
}
/** Changes the address and presses the button while answers are held, when the application does not settle. */
async function saveWhileHeld(app: RenderedApp, requests: UpdateSiteContactRequest[], address: string): Promise<void> {
  const sent = requests.length
  typeWhileHeld(app, address)
  button(app.root, 'Lưu').click()
  await whileHeld(app, () => {
    expect(requests).toHaveLength(sent + 1)
  })
}
function typeWhileHeld(app: RenderedApp, address: string): void {
  const field = fieldByLabel(app.root, 'Địa chỉ') as HTMLTextAreaElement
  field.value = address
  field.dispatchEvent(new Event('input', { bubbles: true }))
}
const saving = (app: RenderedApp) => button(app.root, 'Lưu').classList.contains('ant-btn-loading')
const shown = (app: RenderedApp, name: string) =>
  [...day(app, name).querySelectorAll('input')].filter((input) => input.type === 'text').map((input) => input.value)
const sentDays = (request: UpdateSiteContactRequest | undefined) => {
  const change = request?.businessHoursChange
  if (change?.case !== 'setBusinessSchedule') throw new Error(`no schedule was sent: ${String(change?.case)}`)
  return change.value.days.map(({ open: isOpen, intervals }) =>
    isOpen ? intervals.map(({ opensAt, closesAt }) => `${opensAt}–${closesAt}`).join(', ') : 'Nghỉ',
  )
}

/** Weeks of every shape a user can leave in the form; the same ones in every run (a linear congruential generator). */
function someWeeks(count: number): HoursDraft[] {
  let state = 143
  const below = (limit: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
    return Math.floor((state / 2_147_483_648) * limit)
  }
  const clock = (slot: number) => `${String(Math.floor(slot / 4)).padStart(2, '0')}:${String((slot % 4) * 15).padStart(2, '0')}`
  const intervals = (): IntervalDraft[] => {
    const found: IntervalDraft[] = []
    // Some touch the one before them; each lands at a random place in the list.
    for (let slot = below(20), left = 1 + below(6); left > 0; left--) {
      const closes = slot + 1 + below(8)
      found.splice(below(found.length + 1), 0, { opensAt: clock(slot), closesAt: clock(closes) })
      slot = closes + below(4)
    }
    return found
  }
  // A closed day keeps the times it had, or was never given any.
  const oneDay = (empty: IntervalDraft[]) =>
    below(3) > 0 ? { open: true, intervals: intervals() } : { open: false, intervals: below(2) ? intervals() : empty }
  return Array.from({ length: count }, () => ({ mode: 'week', text: '', days: emptyWeek().map((empty) => oneDay(empty.intervals)) }))
}
const savedDay = ({ open: isOpen, intervals }: HoursDraft['days'][number]) =>
  isOpen
    ? intervals
        .map(({ opensAt, closesAt }) => `${opensAt}–${closesAt}`)
        .sort((a, b) => a.localeCompare(b))
        .join(', ')
    : 'Nghỉ'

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
    await saveAgain(app, requests, 'Địa chỉ mới')
    expect(sentDays(requests[1])).toEqual(sentDays(requests[0]))
  })

  it('knows its own save again, whatever the server made of what was typed', async () => {
    const { app, requests } = await open({ businessHours: 'x', businessSchedule: week(() => [['13:00', '22:00']]) })
    await click(app, button(day(app, 'Thứ hai'), 'Thêm khoảng giờ, Thứ hai'))
    await setInterval(app, 'Thứ hai', 2, '07:00', '11:30')
    await type(app, fieldByLabel(app.root, 'Tên đơn vị'), '  Vietstar  ')
    await type(app, fieldByLabel(app.root, 'Email'), 'LienHe@Example.test')
    await save(app)
    await findBy(app, () => {
      expect(requests).toHaveLength(1)
    })
    // In time order, as it is stored and published.
    expect(shown(app, 'Thứ hai')).toEqual(['07:00', '11:30', '13:00', '22:00'])
    await saveAgain(app, requests, 'Địa chỉ mới')
  })

  it('saves any week twice in a row', async () => {
    const { app, requests } = await open({})
    const editor = app.harness.fixture.debugElement.query(By.directive(BusinessHoursEditor)).componentInstance as BusinessHoursEditor
    for (const [index, draft] of someWeeks(20).entries()) {
      editor.field()().value.set(draft)
      await app.stable()
      await save(app)
      await findBy(app, () => {
        expect(requests).toHaveLength(2 * index + 1)
      })
      await saveAgain(app, requests, `Địa chỉ ${String(index)}`)
      expect(sentDays(requests.at(-1)), JSON.stringify(draft)).toEqual(draft.days.map(savedDay))
    }
  }, 60_000)

  it('keeps what is typed while a save is on its way', async () => {
    const held = gate()
    const { app, requests } = await open({ businessHours: 'x', businessSchedule: week(() => [['07:00', '17:00']]) }, () => held.promise)
    await choose(app, 'Chủ nhật', 'Nghỉ')
    button(app.root, 'Lưu').click()
    await whileHeld(app, () => {
      expect(requests).toHaveLength(1)
    })
    typeWhileHeld(app, 'Gõ trong lúc lưu')
    held.open()
    await findBy(app, () => {
      expect(saving(app)).toBe(false)
    })
    expect(fieldByLabel(app.root, 'Địa chỉ')).toHaveProperty('value', 'Gõ trong lúc lưu')
    await saveAgain(app, requests, 'Gõ trong lúc lưu, xong')
  })

  it("keeps the draft when someone else's change is read while it is being saved", async () => {
    const [reload, second] = [gate(), gate()]
    const answers = [undefined, second.promise]
    const reads = [undefined, reload.promise]
    const { app, requests, saveElsewhere } = await open(
      { businessHours: 'x' },
      () => answers.shift(),
      () => reads.shift(),
    )
    await saveWhileHeld(app, requests, 'Lần lưu đầu')
    await whileHeld(app, () => {
      expect(saving(app)).toBe(false)
    })
    saveElsewhere('Của người khác')
    await saveWhileHeld(app, requests, 'Bản nháp')
    expect(requests[1]?.expectedVersion).toBe(4n)
    reload.open()
    await whileHeld(app, () => {
      expect(texts(app.root, 'vs-changed-elsewhere-alert')).not.toEqual([''])
    })
    second.open()
    await findBy(app, () => {
      expect(app.root.querySelector('vs-error-alert')).not.toBeNull()
    })
    expect(fieldByLabel(app.root, 'Địa chỉ')).toHaveProperty('value', 'Bản nháp')
  })

  it('shows what was saved without waiting for the reload', async () => {
    const reload = gate()
    const reads = [undefined, reload.promise]
    const { app, requests } = await open({ businessHours: 'Giờ cũ' }, undefined, () => reads.shift())
    await click(app, button(app.root, 'Thay bằng lịch theo tuần'))
    await choose(app, 'Thứ hai', 'Nghỉ')
    await click(app, button(day(app, 'Thứ hai'), 'Áp dụng cho cả tuần, từ Thứ hai'))
    expect(hasText(app.root, 'Giờ cũ')).toBe(true)
    await saveWhileHeld(app, requests, 'Địa chỉ mới')
    await whileHeld(app, () => {
      expect(saving(app)).toBe(false)
    })
    expect(hasText(app.root, 'Giờ cũ')).toBe(false)
    expect(allByText(app.root, 'button', 'Giữ giờ đang hiển thị')).toHaveLength(0)
    reload.open()
    await app.stable()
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

  it('gives the focus back to the button of the copy, whether the overwriting is canceled or not', async () => {
    const { app } = await open({
      businessHours: 'x',
      businessSchedule: week((weekday) => [['07:00', weekday === Weekday.SUNDAY ? '12:00' : '17:00']]),
    })
    const start = button(day(app, 'Thứ hai'), 'Sao chép sang…, từ Thứ hai')
    for (const answer of ['Hủy', 'Ghi đè']) {
      start.focus()
      await click(app, start)
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]') ?? document.body
      await click(app, checkboxNamed(dialog, 'Chủ nhật'))
      const copy = button(dialog, 'Sao chép')
      copy.focus()
      await click(app, copy)
      await click(app, button(alertDialog(), answer))
      expect(document.activeElement).toBe(start)
    }
    expect(shown(app, 'Chủ nhật')).toEqual(['07:00', '17:00'])
  })

  it('goes back to the saved week after an edit, and after removing it and starting anew', async () => {
    const { app } = await open({ businessHours: 'x', businessSchedule: week(() => [['07:00', '17:00']]) })
    const undo = () => allByText(app.root, 'button', 'Giữ giờ đang hiển thị')
    expect(undo()).toHaveLength(0)
    await click(app, button(app.root, 'Xóa giờ làm việc'))
    await click(app, button(alertDialog(), 'Xóa'))
    await click(app, button(app.root, 'Thiết lập lịch theo tuần'))
    expect(app.root.querySelectorAll('vs-business-day-row input:checked')).toHaveLength(0)
    await click(app, button(app.root, 'Giữ giờ đang hiển thị'))
    expect(shown(app, 'Thứ hai')).toEqual(['07:00', '17:00'])
    expect(undo()).toHaveLength(0)
    await enter(app, time(app, 'Thứ hai', 1, 'mở cửa'), '09:00')
    expect(undo()).toHaveLength(1)
    await enter(app, time(app, 'Thứ hai', 1, 'mở cửa'), '07:00')
    expect(undo()).toHaveLength(0)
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
    // Read once, with the field: not again for the day and its choice around it.
    const row = day(app, 'Thứ tư')
    const described = [row, ...row.querySelectorAll('*')].filter((element) => element.hasAttribute('aria-describedby'))
    expect(described.filter((element) => !element.matches('input[type="text"]'))).toEqual([])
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

  it('keeps every time that is entered faster than the page renders', async () => {
    const { app, requests } = await open({ businessHours: 'x', businessSchedule: week(() => [['07:00', '17:00']]) })
    const enterAtOnce = (field: HTMLInputElement, value: string) => {
      field.focus()
      field.value = value
      field.dispatchEvent(new Event('input', { bubbles: true }))
      field.blur()
    }
    const [opens, closes] = [time(app, 'Thứ hai', 1, 'mở cửa'), time(app, 'Thứ hai', 1, 'đóng cửa')]
    enterAtOnce(opens, '08:00')
    enterAtOnce(closes, '18:00')
    await app.stable()
    expect(shown(app, 'Thứ hai')).toEqual(['08:00', '18:00'])
    await save(app)
    await findBy(app, () => {
      expect(requests).toHaveLength(1)
    })
    expect(sentDays(requests[0])[0]).toBe('08:00–18:00')
  })

  it('says what is wrong when the day is left, and at once for a text that is no time', async () => {
    const { app } = await open({ businessHours: 'x', businessSchedule: week(() => [['07:00', '17:00']]) })
    const alerts = (name: string) => texts(day(app, name), '[role="alert"]')
    await click(app, button(day(app, 'Thứ hai'), 'Thêm khoảng giờ, Thứ hai'))
    const [opens, closes] = [time(app, 'Thứ hai', 2, 'mở cửa'), time(app, 'Thứ hai', 2, 'đóng cửa')]
    // From one field of the day to the next: the user is not done yet.
    opens.focus()
    closes.focus()
    await app.stable()
    expect(alerts('Thứ hai')).toEqual([])
    fieldByLabel(app.root, 'Địa chỉ').focus()
    await app.stable()
    expect(alerts('Thứ hai')).toEqual(['Nhập đủ giờ mở cửa và giờ đóng cửa.'])

    // The picker empties a field it cannot read, so the reason has to come with it.
    const tuesday = time(app, 'Thứ ba', 1, 'mở cửa')
    tuesday.focus()
    await type(app, tuesday, '25:99')
    time(app, 'Thứ ba', 1, 'đóng cửa').focus()
    await app.stable()
    expect(alerts('Thứ ba')).toEqual(['“25:99” không phải giờ hợp lệ. Nhập giờ theo dạng 24 giờ, ví dụ 07:00.'])
  })

  it('goes on from a time chosen in the panel without calling the interval wrong', async () => {
    const { app } = await open({ businessHours: 'x', businessSchedule: week(() => [['07:00', '17:00']]) })
    const alerts = () => texts(day(app, 'Thứ hai'), '[role="alert"]')
    await click(app, button(day(app, 'Thứ hai'), 'Thêm khoảng giờ, Thứ hai'))
    const opens = time(app, 'Thứ hai', 2, 'mở cửa')
    await click(app, opens)
    const panel = document.querySelector<HTMLElement>('.vs-time-panel') ?? document.body
    await click(app, byText(panel, '[aria-label="Giờ"] .ant-picker-time-panel-cell-inner', '18'))
    await click(app, button(panel, /./))
    expect(opens.value).toBe('18:00')
    expect(document.activeElement).toBe(opens)
    expect(alerts()).toEqual([])
    // Leaving the day from there still counts.
    fieldByLabel(app.root, 'Địa chỉ').focus()
    await app.stable()
    expect(alerts()).toEqual(['Nhập đủ giờ mở cửa và giờ đóng cửa.'])
  })

  it('refuses a week with a day nobody chose, at the first such day', async () => {
    const { app, requests } = await open({})
    await click(app, button(app.root, 'Thiết lập lịch theo tuần'))
    await choose(app, 'Thứ hai', 'Nghỉ')
    await save(app)
    expect(texts(day(app, 'Thứ hai'), '[role="alert"]')).toEqual([])
    expect(texts(day(app, 'Thứ ba'), '[role="alert"]')).toEqual(['Chọn Mở cửa hoặc Nghỉ.'])
    const choice = day(app, 'Thứ ba').querySelector('[role="radiogroup"]')
    expect(document.getElementById(choice?.getAttribute('aria-describedby') ?? '')?.textContent.trim()).toBe('Chọn Mở cửa hoặc Nghỉ.')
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

  it('leaves the hours of a closed day alone when another closed day is copied to it', async () => {
    const { app } = await open({
      businessHours: 'x',
      businessSchedule: week((weekday) => [weekday === Weekday.TUESDAY ? ['08:00', '12:00'] : ['07:00', '17:00']]),
    })
    for (const name of ['Thứ hai', 'Thứ ba']) await choose(app, name, 'Nghỉ')
    await click(app, button(day(app, 'Thứ hai'), 'Áp dụng cho cả tuần, từ Thứ hai'))
    await click(app, button(alertDialog(), 'Ghi đè'))
    expect(shown(app, 'Thứ tư')).toEqual([])
    await choose(app, 'Thứ ba', 'Mở cửa')
    expect(shown(app, 'Thứ ba')).toEqual(['08:00', '12:00'])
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
    const { app } = await open({ businessHours: 'x', businessSchedule: week(() => [['07:00', '17:00']]) }, () => {
      throw new ConnectError('stale', Code.Aborted)
    })
    await choose(app, 'Chủ nhật', 'Nghỉ')
    await save(app)
    // The button may be a screen away from the message.
    const error = await findBy(app, () => {
      const alert = app.root.querySelector('vs-error-alert')
      expect(alert).not.toBeNull()
      expect(document.activeElement).toBe(alert)
      return alert
    })
    expect(error?.textContent).toContain('Dữ liệu vừa được người khác thay đổi.')
    expect(shown(app, 'Chủ nhật')).toEqual([])
    expect(shown(app, 'Thứ bảy')).toEqual(['07:00', '17:00'])
  })
})
