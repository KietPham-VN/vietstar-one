import { Code } from '@connectrpc/connect'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { choose } from '../testing/operations-menu'
import {
  allByText,
  byText,
  checkboxNamed,
  click,
  fieldByLabel,
  findBy,
  hasText,
  PRELOAD_TIMEOUT_MS,
  preloadApp,
  type RenderedApp,
  renderApp,
  type,
} from '../testing/render-app'
import { staffForms } from '../testing/staff-forms'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)
afterEach(() => {
  vi.restoreAllMocks()
})

type Label = string | RegExp
const field = (app: RenderedApp, label: Label) => fieldByLabel(app.root, label) as HTMLInputElement

/** Opens the page and waits until its form can be sent. */
async function open(at: string, label: Label, refusal?: Parameters<typeof staffForms>[0]): Promise<RenderedApp> {
  const app = await renderApp(at, staffForms(refusal))
  await findBy(app, () => field(app, label))
  return app
}

async function fill(app: RenderedApp, values: readonly (readonly [Label, string])[]): Promise<void> {
  for (const [label, value] of values) {
    const control = field(app, label)
    if (!(control instanceof HTMLSelectElement)) {
      await type(app, control, value)
      continue
    }
    control.value = value
    control.dispatchEvent(new Event('input', { bubbles: true }))
    await choose(app, control, value)
  }
}

async function send(app: RenderedApp, button: Label): Promise<void> {
  await findBy(app, () => {
    expect((byText(app.root, 'button', button) as HTMLButtonElement).disabled).toBe(false)
  })
  await click(app, byText(app.root, 'button', button))
}

const isAt = (app: RenderedApp, label: Label) =>
  findBy(app, () => {
    expect(document.activeElement).toBe(field(app, label))
  })

describe('a form sent with mistakes', () => {
  it.each<{ name: string; at: string; values?: [Label, string][]; button: Label; first: Label }>([
    { name: 'a new product', at: '/admin/products/new', button: 'Tạo bản nháp', first: 'Tên sản phẩm' },
    { name: 'the price of a product', at: '/admin/products/p-1', values: [['Giá tham khảo (VND)', 'abc']], button: 'Lưu', first: /^Giá/ },
    { name: 'a photo', at: '/admin/products/p-1?tab=photos', button: 'Tải ảnh lên', first: 'Tệp ảnh' },
    { name: 'the contact information', at: '/admin/site', values: [['Email', 'an@']], button: 'Lưu', first: 'Email' },
    { name: 'a new user', at: '/admin/users/new', button: 'Tạo người dùng', first: 'Tên đăng nhập' },
    { name: 'a user', at: '/admin/users/u-2', values: [['Email', 'an@']], button: 'Lưu', first: 'Email' },
    { name: 'a role to assign', at: '/admin/users/u-2?tab=access', button: 'Gán vai trò', first: 'Vai trò' },
    { name: 'a new role', at: '/admin/roles/new', button: 'Tạo vai trò', first: 'Tên' },
    { name: 'a role', at: '/admin/roles/r-1', values: [['Tên', ' ']], button: 'Lưu', first: 'Tên' },
    { name: 'a new branch', at: '/operations/branches/new', values: [['Mã chi nhánh', 'Q1']], button: 'Tạo chi nhánh', first: /^Tên chi/ },
    { name: 'a branch', at: '/operations/branches/Q1', values: [['Địa chỉ', '']], button: 'Lưu thay đổi', first: 'Địa chỉ' },
    { name: 'a new table', at: '/operations/branches/Q1', button: 'Thêm bàn', first: 'Mã bàn mới' },
    { name: 'a new menu item', at: '/operations/menu/items/new', button: 'Thêm món', first: 'Danh mục' },
    {
      name: 'a menu item',
      at: '/operations/menu/items/i-1',
      values: [['Giá cỡ 1 (VND)', 'x']],
      button: 'Lưu thay đổi',
      first: 'Giá cỡ 1 (VND)',
    },
    { name: 'a new modifier group', at: '/operations/menu/modifier-groups/new', button: 'Thêm nhóm', first: 'Tên nhóm' },
    { name: 'goods received', at: '/operations/stock/receive', button: 'Ghi nhận nhập kho', first: 'Nguyên liệu' },
    { name: 'the next line of goods', at: '/operations/stock/receive', button: 'Ghi nhận và nhập tiếp', first: 'Nguyên liệu' },
  ])('goes to the first field of $name', async ({ at, values = [], button, first }) => {
    const app = await open(at, first)
    await fill(app, values)
    await send(app, button)
    await isAt(app, first)
    expect(field(app, first).closest('[aria-invalid="true"]')).not.toBeNull()
  })

  it('goes to the part of a specification that is missing', async () => {
    const app = await open('/admin/products/p-1', 'Tên sản phẩm')
    await click(app, byText(app.root, 'button', 'Thêm thông số'))
    await fill(app, [['Thông số 1', 'Điện áp']])
    await send(app, 'Lưu')
    await isAt(app, 'Giá trị')
    expect(document.getElementById(field(app, 'Giá trị').getAttribute('aria-describedby') ?? '')?.textContent).toContain('Nhập đủ tên')
    expect(field(app, 'Thông số 1').getAttribute('aria-invalid')).toBe('false')
  })

  it('goes to the words when they are about no single field', async () => {
    const app = await open('/operations/menu/items/i-1', 'Tên món')
    for (const box of app.root.querySelectorAll<HTMLInputElement>('vs-priced-rows input[type="checkbox"]:checked')) await click(app, box)
    await send(app, 'Lưu thay đổi')
    await findBy(app, () => {
      expect(document.activeElement?.textContent).toContain('Giữ ít nhất một cỡ đang bán.')
    })
  })

  it('brings the field into view with its label, and only when it is not', async () => {
    const app = await open('/admin/roles/new', 'Tên')
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView')
    const box = vi.spyOn(Element.prototype, 'getBoundingClientRect')
    const sendAt = async (top: number) => {
      scrolled.mockClear()
      box.mockReturnValue(new DOMRect(0, top, 300, 60))
      ;(document.activeElement as HTMLElement).blur()
      await send(app, 'Tạo vai trò')
      await isAt(app, 'Tên')
      return scrolled.mock.contexts
    }
    expect(await sendAt(200)).toEqual([])
    // Under the top bar, and below the window.
    expect(await sendAt(20)).toEqual([field(app, 'Tên').closest('vs-form-field')])
    expect(await sendAt(window.innerHeight - 30)).toEqual([field(app, 'Tên').closest('vs-form-field')])
  })
})

describe('a form the server refuses', () => {
  const NEW_USER: [Label, string][] = [
    ['Tên đăng nhập', 'an.nguyen'],
    ['Tên hiển thị', 'An'],
    ['Email', 'an@example.test'],
  ]
  const NEW_BRANCH: [Label, string][] = [
    ['Mã chi nhánh', 'Q1'],
    ['Tên chi nhánh', 'Quận 1'],
    ['Địa chỉ', '1 Lê Lợi'],
  ]
  it.each<{ at: string; values: [Label, string][]; button: Label; first: Label; says: string }>([
    {
      at: '/admin/products/p-1',
      values: [['Thương hiệu', 'Mahlkönig']],
      button: 'Lưu',
      first: /^Đ[ưị]/,
      says: 'đã được dùng cho một sản phẩm khác',
    },
    { at: '/admin/users/new', values: NEW_USER, button: 'Tạo người dùng', first: 'Tên đăng nhập', says: 'Kiểm tra cả hai' },
    { at: '/admin/users/u-2', values: [['Email', 'an@example.test']], button: 'Lưu', first: 'Email', says: 'Email này đã được dùng' },
    { at: '/admin/roles/new', values: [['Tên', 'Kho']], button: 'Tạo vai trò', first: 'Tên', says: 'Tên này đã được dùng' },
    { at: '/admin/roles/r-1', values: [['Tên', 'Quầy']], button: 'Lưu', first: 'Tên', says: 'Tên này đã được dùng' },
    {
      at: '/operations/branches/new',
      values: NEW_BRANCH,
      button: 'Tạo chi nhánh',
      first: 'Mã chi nhánh',
      says: 'Mã chi nhánh này đã được dùng.',
    },
    {
      at: '/operations/branches/Q1',
      values: [['Mã bàn mới', 'B1']],
      button: 'Thêm bàn',
      first: 'Mã bàn mới',
      says: 'đã có bàn với mã này',
    },
    {
      at: '/operations/menu/items/i-1',
      values: [['Tên món', 'Trà']],
      button: 'Lưu thay đổi',
      first: 'Tên món',
      says: 'Tên này đã được dùng.',
    },
    {
      at: '/operations/menu/modifier-groups/g-1',
      values: [['Tên nhóm', 'Đá']],
      button: 'Lưu thay đổi',
      first: 'Tên nhóm',
      says: 'Tên này đã được dùng.',
    },
    {
      at: '/operations/menu/modifier-groups/new',
      values: [
        ['Tên nhóm', 'Đá'],
        ['Tên tùy chọn 1', 'Ít đá'],
      ],
      button: 'Thêm nhóm',
      first: 'Tên nhóm',
      says: 'Tên này đã được dùng.',
    },
  ])('names the value that is taken at its field on $at', async ({ at, values, button, first, says }) => {
    const app = await open(at, first, Code.AlreadyExists)
    await fill(app, values)
    await send(app, button)
    await isAt(app, first)
    const taken = field(app, first)
    expect(taken.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(taken.getAttribute('aria-describedby') ?? '')?.textContent).toContain(says)
    expect(app.root.querySelector('vs-error-alert')).toBeNull()

    // The same value can be sent again: whoever had it may have given it up.
    await send(app, button)
    await isAt(app, first)
    await type(app, taken, `${taken.value}2`)
    expect(hasText(app.root, says)).toBe(false)
    expect(taken.getAttribute('aria-invalid')).toBe('false')
  })

  it.each<{ at: string; label: Label; button: Label }>([
    { at: '/admin/products/p-1', label: 'Địa chỉ trang', button: 'Lưu' },
    { at: '/admin/users/u-2', label: 'Email', button: 'Lưu' },
    { at: '/admin/roles/r-1', label: 'Tên', button: 'Lưu' },
    { at: '/operations/menu/items/i-1', label: 'Tên món', button: 'Lưu thay đổi' },
    { at: '/operations/menu/modifier-groups/g-1', label: 'Tên nhóm', button: 'Lưu thay đổi' },
  ])('says no more that a value is taken once it was saved on $at', async ({ at, label, button }) => {
    let saves = 0
    const app = await open(at, label, () => (++saves === 1 ? Code.AlreadyExists : undefined))
    const marked = () => field(app, label).getAttribute('aria-invalid')
    await type(app, field(app, label), `${field(app, label).value.replace('@', '9@')}${at.includes('users') ? '' : '9'}`)
    await send(app, button)
    await findBy(app, () => {
      expect(marked()).toBe('true')
    })
    await send(app, button)
    await findBy(app, () => {
      expect(saves).toBe(2)
      expect(marked()).toBe('false')
    })
  })

  it('leaves out an error of another form on the page', async () => {
    const answers = [Code.Internal]
    const app = await open('/operations/menu/items/i-1', 'Tên món', () => answers.shift())
    const [group] = await findBy(app, () => allByText(app.root, 'vs-item-modifier-groups button', /^Bỏ nhóm/))
    if (!group) throw new Error('the item has no group')
    await click(app, group)
    await click(app, byText(app.root, 'button', 'Lưu nhóm tùy chọn'))
    await findBy(app, () => {
      expect(app.root.querySelector('vs-item-modifier-groups vs-error-alert')).not.toBeNull()
    })
    await type(app, field(app, 'Tên món'), 'Trà')
    await send(app, 'Lưu thay đổi')
    await findBy(app, () => {
      expect(answers).toHaveLength(0)
    })
    expect(document.activeElement?.localName).not.toBe('vs-error-alert')
  })

  it('names a taken name of a new menu item at its field', async () => {
    const app = await open('/operations/menu/items/new', 'Tên món', Code.AlreadyExists)
    await click(app, checkboxNamed(app.root, 'Món chỉ có một cỡ'))
    await fill(app, [
      ['Danh mục', 'c-1'],
      ['Tên món', 'Trà đào'],
      ['Giá (VND)', '39.000'],
    ])
    await send(app, 'Thêm món')
    await isAt(app, 'Tên món')
    expect(hasText(app.root, 'Tên này đã được dùng.')).toBe(true)
  })

  it.each<{ at: string; values: [Label, string][]; button: Label }>([
    { at: '/admin/products/p-1', values: [['Thương hiệu', 'Mahlkönig']], button: 'Lưu' },
    { at: '/admin/site', values: [['Địa chỉ', '2 Lê Lợi']], button: 'Lưu' },
    { at: '/admin/users/new', values: NEW_USER, button: 'Tạo người dùng' },
    { at: '/admin/roles/r-1', values: [['Tên', 'Quầy']], button: 'Lưu' },
    { at: '/operations/branches/Q1', values: [['Địa chỉ', '2 Lê Lợi']], button: 'Lưu thay đổi' },
    { at: '/operations/menu/items/i-1', values: [['Tên món', 'Trà']], button: 'Lưu thay đổi' },
  ])('goes to the alert when no field is named on $at', async ({ at, values, button }) => {
    const app = await open(at, values[0]?.[0] ?? '', Code.Internal)
    await fill(app, values)
    await send(app, button)
    await findBy(app, () => {
      expect(document.activeElement?.localName).toBe('vs-error-alert')
    })
  })
})
