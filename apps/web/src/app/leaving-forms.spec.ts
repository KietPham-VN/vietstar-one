import { Location } from '@angular/common'
import { TestBed } from '@angular/core/testing'
import { type Event, NavigationSkipped, Router, Scroll } from '@angular/router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { choose } from '../testing/operations-menu'
import {
  alertDialog,
  allByText,
  byText,
  checkboxNamed,
  click,
  fieldByLabel,
  findBy,
  gate,
  hasText,
  openHeld,
  PRELOAD_TIMEOUT_MS,
  preloadApp,
  type RenderedApp,
  renderApp,
  texts,
  type,
  whileHeld,
} from '../testing/render-app'
import { staffForms } from '../testing/staff-forms'
import { SessionExpiry } from './core/session/session-expiry'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)
afterEach(() => {
  vi.restoreAllMocks()
})

const url = () => TestBed.inject(Router).url
const asked = () => document.querySelector('[role="alertdialog"]') !== null
const field = (app: RenderedApp, label: string | RegExp) => fieldByLabel(app.root, label) as HTMLInputElement
const press = (app: RenderedApp, name: string | RegExp) => click(app, byText(app.root, 'button', name))
/** Leaves by the menu beside the page. */
const leave = (app: RenderedApp) => {
  const [link] = allByText(app.root, 'a[href="/dashboard"]', /Tổng quan/)
  if (!link) throw new Error('no link to the dashboard')
  link.click()
}
/** The question; the application does not settle while the navigation waits for its answer. */
const question = async (app: RenderedApp): Promise<HTMLElement> => {
  await whileHeld(app, () => {
    expect(texts(alertDialog(), 'h2')).toEqual(['Bỏ thay đổi?'])
  })
  return alertDialog()
}
const answer = async (app: RenderedApp, name: 'Ở lại' | 'Bỏ thay đổi') => {
  await click(app, byText(await question(app), 'button', name))
}
const arrives = (app: RenderedApp, at: string | RegExp) =>
  findBy(app, () => {
    expect(url()).toMatch(at)
  })
/** Whether closing or reloading the tab is held up. */
const tabHeld = () => !window.dispatchEvent(new window.Event('beforeunload', { cancelable: true }))

/** The guard waits for a reload that a missing script may cause. */
const HELD_AGAIN = { timeout: 3000 }

interface Page {
  name: string
  at: string
  label: string | RegExp
  /** Opens the form on the page. */
  open?: (app: RenderedApp) => Promise<void>
}

const typeAll = async (app: RenderedApp, values: readonly (readonly [string | RegExp, string])[]) => {
  for (const [label, value] of values) await type(app, field(app, label), value)
}

const PAGES: Page[] = [
  { name: 'a new product', at: '/admin/products/new', label: 'Mô tả chi tiết' },
  { name: 'a product', at: '/admin/products/p-1', label: 'Tên sản phẩm' },
  { name: 'a photo to upload', at: '/admin/products/p-1?tab=photos', label: 'Mô tả ảnh' },
  { name: "a photo's description", at: '/admin/products/p-1?tab=photos', label: 'Mô tả ảnh 1' },
  { name: 'the public contact information', at: '/admin/site', label: 'Địa chỉ' },
  { name: 'a new user', at: '/admin/users/new', label: 'Tên hiển thị' },
  { name: 'a user', at: '/admin/users/u-2', label: 'Tên hiển thị' },
  { name: 'a new role', at: '/admin/roles/new', label: 'Mô tả' },
  { name: 'a role', at: '/admin/roles/r-1', label: 'Tên' },
  { name: 'the own name', at: '/profile', label: 'Tên hiển thị', open: (app) => press(app, /^Sửa/) },
  { name: 'a new branch', at: '/operations/branches/new', label: 'Địa chỉ' },
  { name: 'a branch', at: '/operations/branches/Q1', label: 'Tên chi nhánh' },
  { name: 'a new table of a branch', at: '/operations/branches/Q1', label: 'Mã bàn mới' },
  { name: 'a new menu item', at: '/operations/menu/items/new', label: 'Tên món' },
  { name: 'a menu item', at: '/operations/menu/items/i-1', label: 'Giá cỡ 1 (VND)' },
  { name: 'a new modifier group', at: '/operations/menu/modifier-groups/new', label: 'Tên nhóm' },
  { name: 'a modifier group', at: '/operations/menu/modifier-groups/g-1', label: 'Chọn tối đa' },
  { name: 'goods received', at: '/operations/stock/receive', label: 'Số chứng từ' },
]

async function open(
  at: string,
  label: string | RegExp,
  ready?: (app: RenderedApp) => Promise<void>,
  held?: Promise<void>,
): Promise<RenderedApp> {
  const app = await renderApp(at, staffForms(undefined, held))
  if (ready) await findBy(app, () => ready(app))
  await findBy(app, () => field(app, label))
  return app
}

describe('leaving a form with unsaved changes', () => {
  it.each(PAGES)('asks for $name, keeps what was typed, and does not ask once it is changed back', async ({ at, label, open: ready }) => {
    const app = await open(at, label, ready)
    const before = field(app, label).value
    await type(app, field(app, label), `${before}9`)
    expect(tabHeld()).toBe(true)

    leave(app)
    await answer(app, 'Ở lại')
    expect(asked()).toBe(false)
    expect(url()).toBe(at)
    expect(field(app, label).value).toBe(`${before}9`)

    await type(app, field(app, label), before)
    expect(tabHeld()).toBe(false)
    leave(app)
    await arrives(app, '/dashboard')
  })

  it('leaves when the changes are given up, and the browser does not ask again', async () => {
    const app = await open('/admin/products/p-1', 'Tên sản phẩm')
    await type(app, field(app, 'Tên sản phẩm'), 'Khác')
    leave(app)
    await answer(app, 'Bỏ thay đổi')
    expect(tabHeld()).toBe(false)
    await arrives(app, '/dashboard')
    expect(asked()).toBe(false)
  })

  it('stays on Escape, and asks again the next time', async () => {
    const app = await open('/admin/users/new', 'Email')
    await type(app, field(app, 'Email'), 'an@example.test')
    for (const attempt of ['/admin/users/new', '/admin/users/new']) {
      leave(app)
      const dialog = await question(app)
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await app.stable()
      expect(asked()).toBe(false)
      expect(url()).toBe(attempt)
    }
  })

  it("keeps the browser's history and the place on the page when the user stays after Back", async () => {
    const app = await renderApp('/admin/users', staffForms())
    await click(app, await findBy(app, () => byText(app.root, 'a', /Thêm người dùng/)))
    await arrives(app, '/admin/users/new')
    await type(app, await findBy(app, () => field(app, 'Email')), 'an@example.test')
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(420)
    const scrolled = vi.spyOn(window, 'scrollTo').mockReturnValue()
    const location = TestBed.inject(Location)
    const router = TestBed.inject(Router)
    router.setUpLocationChangeListener()
    const restored: Event[] = []
    router.events.subscribe((event) => {
      if (event instanceof NavigationSkipped) restored.push(event)
    })
    // Twice: the first stay must leave the page before this one where it is.
    for (const attempt of [1, 2]) {
      location.back()
      await answer(app, 'Ở lại')
      await findBy(app, () => {
        expect(restored).toHaveLength(attempt)
      })
      expect(location.path()).toBe('/admin/users/new')
      // What the router's scrolling reports, which only a real start of the application sets up.
      ;(router.events as unknown as { next: (event: Event) => void }).next(new Scroll(restored[0] as NavigationSkipped, null, null))
      await app.stable()
      expect(scrolled.mock.calls).toHaveLength(attempt)
      expect(scrolled).toHaveBeenLastCalledWith(0, 420)
    }
    location.back()
    await answer(app, 'Bỏ thay đổi')
    await arrives(app, /^\/admin\/users$/)
  })

  it('does not ask when only the query of the page changes', async () => {
    const app = await open('/admin/products/p-1', 'Tên sản phẩm')
    await type(app, field(app, 'Tên sản phẩm'), 'Khác')
    await click(app, byText(app.root, '[role="tab"]', /^Ảnh/))
    await arrives(app, /tab=photos/)
    expect(asked()).toBe(false)
    expect(tabHeld()).toBe(true)
  })

  it('takes a permission given back in the matrix for no change', async () => {
    const app = await open('/admin/roles/r-1', 'Tên')
    const box = () => {
      const [input] = app.root.querySelectorAll<HTMLInputElement>('vs-permission-matrix tbody input[type="checkbox"]:checked')
      if (!input) throw new Error('no permission is chosen')
      return input
    }
    const first = await findBy(app, box)
    await click(app, first)
    expect(tabHeld()).toBe(true)
    await click(app, first)
    expect(tabHeld()).toBe(false)
  })
})

describe('leaving a form that was saved', () => {
  it('asks for a role that is chosen but not yet assigned', async () => {
    const app = await open('/admin/users/u-2?tab=access', 'Vai trò')
    await findBy(app, () => {
      expect(field(app, 'Vai trò').disabled).toBe(false)
    })
    expect(tabHeld()).toBe(false)
    const role = field(app, 'Vai trò')
    role.value = 'r-1'
    role.dispatchEvent(new Event('input', { bubbles: true }))
    await app.stable()
    expect(tabHeld()).toBe(true)
    await press(app, 'Gán vai trò')
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã gán vai trò.')).toBe(true)
    })
    expect(tabHeld()).toBe(false)
  })

  it.each([
    { at: '/admin/products/p-1', label: 'Giá tham khảo (VND)', value: '99000000', button: 'Lưu', done: 'Đã lưu thay đổi.' },
    { at: '/admin/site', label: 'Địa chỉ', value: ' 2 Lê Lợi ', button: 'Lưu', done: 'Đã lưu thông tin liên hệ.' },
    { at: '/admin/users/u-2', label: 'Tên hiển thị', value: ' Thủ kho mới ', button: 'Lưu', done: 'Đã lưu thay đổi.' },
    { at: '/admin/roles/r-1', label: 'Tên', value: ' Kho mới ', button: 'Lưu', done: 'Đã lưu vai trò.' },
    {
      at: '/operations/branches/Q1',
      label: 'Tên chi nhánh',
      value: ' Quận Một ',
      button: 'Lưu thay đổi',
      done: 'Đã lưu thông tin chi nhánh.',
    },
    { at: '/operations/menu/items/i-1', label: 'Tên món', value: 'Cà phê sữa đá', button: 'Lưu thay đổi', done: 'Đã lưu món.' },
    {
      at: '/operations/menu/modifier-groups/g-1',
      label: 'Tên nhóm',
      value: 'Topping mới',
      button: 'Lưu thay đổi',
      done: 'Đã lưu nhóm tùy chọn.',
    },
  ])('does not ask at $at, whatever the reads say meanwhile', async ({ at, label, value, button, done }) => {
    const app = await open(at, label)
    await type(app, field(app, label), value)
    await press(app, button)
    await findBy(app, () => {
      expect(hasText(document.body, done)).toBe(true)
    })
    expect(tabHeld()).toBe(false)
    leave(app)
    await arrives(app, '/dashboard')
    expect(asked()).toBe(false)
  })

  it('leads on from a new product', async () => {
    const app = await open('/admin/products/new', 'Tên sản phẩm')
    await type(app, field(app, 'Tên sản phẩm'), 'Máy xay EK43')
    for (const label of ['Nhóm sản phẩm', 'Tình trạng']) {
      const select = field(app, label)
      select.value = select.querySelectorAll('option')[1]?.value ?? ''
      select.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await app.stable()
    await press(app, 'Tạo bản nháp')
    await arrives(app, /^\/admin\/products\/p-1\?/)
    expect(asked()).toBe(false)
  })

  it.each([
    {
      at: '/admin/users/new',
      values: [
        ['Tên đăng nhập', 'an.nguyen'],
        ['Tên hiển thị', 'An'],
        ['Email', 'an@example.test'],
      ] as const,
      button: 'Tạo người dùng',
      next: /^\/admin\/users\/u-2/,
    },
    { at: '/admin/roles/new', values: [['Tên', 'Kho']] as const, button: 'Tạo vai trò', next: '/admin/roles/r-1' },
    {
      at: '/operations/branches/new',
      values: [
        ['Mã chi nhánh', 'Q1'],
        ['Tên chi nhánh', 'Quận 1'],
        ['Địa chỉ', '1 Lê Lợi'],
      ] as const,
      button: 'Tạo chi nhánh',
      next: '/operations/branches/Q1',
    },
    {
      at: '/operations/menu/modifier-groups/new',
      values: [
        ['Tên nhóm', 'Đá'],
        ['Tên tùy chọn 1', 'Ít đá'],
      ] as const,
      button: 'Thêm nhóm',
      next: /^\/operations\/menu$/,
    },
  ])('leads on from $at', async ({ at, values, button, next }) => {
    const app = await open(at, values[0][0])
    await findBy(app, () => {
      expect((byText(app.root, 'button', button) as HTMLButtonElement).disabled).toBe(false)
    })
    await typeAll(app, values)
    await press(app, button)
    await arrives(app, next)
    expect(asked()).toBe(false)
  })

  it('leads on from a new menu item', async () => {
    const app = await open('/operations/menu/items/new', 'Tên món')
    await choose(app, field(app, 'Danh mục'), 'c-1')
    await click(app, checkboxNamed(app.root, 'Món chỉ có một cỡ'))
    await typeAll(app, [
      ['Tên món', 'Trà đào'],
      ['Giá (VND)', '39.000'],
    ])
    await press(app, 'Thêm món')
    await arrives(app, /^\/operations\/menu$/)
    expect(asked()).toBe(false)
  })

  it('leads on from a role that was deleted while it was being changed', async () => {
    const app = await open('/admin/roles/r-1', 'Tên')
    await type(app, field(app, 'Tên'), 'Khác')
    await press(app, 'Xóa')
    await click(app, byText(await findBy(app, alertDialog), 'button', 'Xóa'))
    await arrives(app, /^\/admin\/roles$/)
    expect(asked()).toBe(false)
  })

  it('takes the document kept for the next line of a delivery for no change, and the next line for one', async () => {
    const app = await open('/operations/stock/receive', 'Nguyên liệu')
    const line = async () => {
      await choose(app, field(app, 'Nguyên liệu'), 'g-1')
      await choose(app, field(app, 'Đơn vị'), field(app, 'Đơn vị').querySelectorAll('option')[1]?.value ?? '')
      await typeAll(app, [
        ['Số lượng', '2'],
        [/^Đơn giá/, '20'],
      ])
    }
    await type(app, field(app, 'Số chứng từ'), 'PN-01')
    await line()
    await press(app, 'Ghi nhận và nhập tiếp')
    await findBy(app, () => {
      expect(field(app, 'Số lượng').value).toBe('')
    })
    expect(field(app, 'Số chứng từ').value).toBe('PN-01')
    expect(tabHeld()).toBe(false)

    await line()
    expect(tabHeld()).toBe(true)
    await press(app, 'Ghi nhận nhập kho')
    await arrives(app, /^\/operations\/stock\?/)
    expect(asked()).toBe(false)
  })
})

describe('what is typed while the form is being saved', () => {
  /** Types without waiting for the application, which does not settle while the answer is held. */
  const typeHeld = (app: RenderedApp, label: string, value: string) => {
    const control = field(app, label)
    control.value = value
    control.dispatchEvent(new window.Event('input', { bubbles: true }))
  }

  it.each<{ at: string; values: [string, string][]; button: string }>([
    {
      at: '/admin/users/new',
      values: [
        ['Tên đăng nhập', 'an.nguyen'],
        ['Email', 'an@example.test'],
        ['Tên hiển thị', 'An'],
      ],
      button: 'Tạo người dùng',
    },
    {
      at: '/operations/branches/new',
      values: [
        ['Mã chi nhánh', 'Q1'],
        ['Tên chi nhánh', 'Quận 1'],
        ['Địa chỉ', '1 Lê Lợi'],
      ],
      button: 'Tạo chi nhánh',
    },
  ])('is not taken for saved on $at', async ({ at, values, button }) => {
    const { promise, open: answerSave } = gate()
    const [label] = values.at(-1) ?? ['']
    const app = await open(at, label, undefined, promise)
    await typeAll(app, values)
    byText(app.root, 'button', button).click()
    typeHeld(app, label, 'Khác')
    answerSave()
    await answer(app, 'Ở lại')
    expect(field(app, label).value).toBe('Khác')
  })

  it('is not taken for saved on a new menu item', async () => {
    const { promise, open: answerSave } = gate()
    const app = await open('/operations/menu/items/new', 'Tên món', undefined, promise)
    await choose(app, field(app, 'Danh mục'), 'c-1')
    await click(app, checkboxNamed(app.root, 'Món chỉ có một cỡ'))
    await typeAll(app, [
      ['Tên món', 'Trà đào'],
      ['Giá (VND)', '39.000'],
    ])
    byText(app.root, 'button', 'Thêm món').click()
    typeHeld(app, 'Tên món', 'Trà vải')
    answerSave()
    await answer(app, 'Ở lại')
    expect(field(app, 'Tên món').value).toBe('Trà vải')
  })

  it.each(['Ghi nhận và nhập tiếp', 'Ghi nhận nhập kho'])('is not taken for saved after "%s"', async (button) => {
    const { promise, open: answerSave } = gate()
    const app = await open('/operations/stock/receive', 'Nguyên liệu', undefined, promise)
    await choose(app, field(app, 'Nguyên liệu'), 'g-1')
    await choose(app, field(app, 'Đơn vị'), field(app, 'Đơn vị').querySelectorAll('option')[1]?.value ?? '')
    await typeAll(app, [
      ['Số lượng', '2'],
      [/^Đơn giá/, '20'],
      ['Số chứng từ', 'PN-01'],
    ])
    byText(app.root, 'button', button).click()
    typeHeld(app, 'Số chứng từ', 'PN-02')
    answerSave()
    if (button === 'Ghi nhận nhập kho') await answer(app, 'Ở lại')
    else
      await findBy(app, () => {
        expect(field(app, 'Số lượng').value).toBe('')
      })
    expect(field(app, 'Số chứng từ').value).toBe('PN-02')
    expect(tabHeld()).toBe(true)
  })
})

describe('a role assigned while the next one is being chosen', () => {
  it.each(['', 'r-2'])('empties the form only when nothing was chosen meanwhile (%j)', async (meanwhile) => {
    const { promise, open: answerSave } = gate()
    const app = await open('/admin/users/u-2?tab=access', 'Vai trò', undefined, promise)
    const select = (id: string) => document.getElementById(id) as HTMLSelectElement
    const pick = (id: string, value: string) => {
      select(id).value = value
      select(id).dispatchEvent(new window.Event('input', { bubbles: true }))
    }
    await findBy(app, () => {
      expect(select('assign-role').querySelector('[value="r-1"]')).not.toBeNull()
      expect(select('assign-role').disabled).toBe(false)
    })
    pick('assign-role', 'r-1')
    await app.stable()
    byText(app.root, 'button', 'Gán vai trò').click()
    if (meanwhile) pick('assign-role', meanwhile)
    answerSave()
    await findBy(app, () => {
      expect(byText(app.root, 'button', 'Gán vai trò').classList.contains('ant-btn-loading')).toBe(false)
    })
    expect(select('assign-role').value).toBe(meanwhile)
    expect(tabHeld()).toBe(meanwhile !== '')
  })
})

describe('a page that cannot be opened', () => {
  it('leaves the form guarded', async () => {
    const app = await open('/admin/users/new', 'Email')
    await type(app, field(app, 'Email'), 'an@example.test')
    const router = TestBed.inject(Router)
    router.resetConfig([{ path: 'broken', loadComponent: () => Promise.reject(new Error('broken')) }, ...router.config])
    const opened = router.navigateByUrl('/broken').catch(() => false)
    await answer(app, 'Bỏ thay đổi')
    await opened
    await vi.waitFor(() => {
      expect(tabHeld()).toBe(true)
    }, HELD_AGAIN)
    expect(field(app, 'Email').value).toBe('an@example.test')
  })
})

describe('a branch chosen for a role, then no scope', () => {
  it('is nothing to lose', async () => {
    const app = await open('/admin/users/u-2?tab=access', 'Vai trò')
    const pick = async (id: string, value: string) => {
      const select = await findBy(app, () => {
        const found = document.getElementById(id)
        if (!found?.querySelector(`[value="${value}"]:enabled`)) throw new Error(`${value} cannot be chosen`)
        return found as HTMLSelectElement
      })
      select.value = value
      select.dispatchEvent(new window.Event('input', { bubbles: true }))
      await app.stable()
    }
    await pick('assign-scope', 'branch')
    await pick('assign-branch', 'b-1')
    expect(tabHeld()).toBe(true)
    await pick('assign-scope', '')
    expect(tabHeld()).toBe(false)
  })
})

describe('the end of the session', () => {
  it('goes to sign-in without a question, also while one is open', async () => {
    const app = await open('/admin/users/new', 'Email')
    await type(app, field(app, 'Email'), 'an@example.test')
    leave(app)
    await question(app)
    TestBed.inject(SessionExpiry).expired()
    await whileHeld(app, () => {
      expect(url()).toMatch(/^\/login/)
    })
    expect(asked()).toBe(false)
    expect(tabHeld()).toBe(false)
  })

  it('signs out without a question', async () => {
    const app = await open('/admin/users/new', 'Email')
    await type(app, field(app, 'Email'), 'an@example.test')
    await press(app, /Admin/)
    // The form post leaves the page in the same task.
    const [item] = allByText(document, '[role="menuitem"]', /^Đăng xuất/)
    if (!item) throw new Error('no way to sign out')
    item.click()
    const held = tabHeld()
    expect(app.submitted).toHaveLength(1)
    expect(held).toBe(false)
  })
})

describe('a question that another navigation replaces', () => {
  it('goes away with its navigation', async () => {
    const app = await open('/admin/users/new', 'Email')
    await type(app, field(app, 'Email'), 'an@example.test')
    leave(app)
    await question(app)
    const { promise, open: finish } = gate()
    const router = TestBed.inject(Router)
    router.resetConfig([{ path: 'held', canMatch: [() => promise.then(() => true)], children: [] }, ...router.config])
    await openHeld(app, '/held', () => {
      expect(asked()).toBe(false)
    })
    finish()
    await answer(app, 'Ở lại')
    expect(url()).toBe('/admin/users/new')
  })
})
