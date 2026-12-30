import { TestBed } from '@angular/core/testing'
import { Router } from '@angular/router'
import { Code } from '@connectrpc/connect'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  dialogNamed,
  fieldsetOf,
  held,
  menuFixture,
  menuLists,
  nextPage,
  pagedAnswer,
  part,
  Q1,
  recorder,
  refused,
  renderStaff,
  rowTexts,
} from '../../../../testing/operations-menu'
import {
  byText,
  click,
  fieldByLabel,
  findBy,
  hasText,
  PRELOAD_TIMEOUT_MS,
  preloadApp,
  tableByCaption,
  texts,
  type,
} from '../../../../testing/render-app'
import { P, type PermissionCode } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const Q2 = { ...Q1, id: 'b-2', code: 'TD', name: 'Thủ Đức' }
const MANAGER = { global: [P.menuRead, P.menuManage] }

/** Set by a test: GetMenu fails after the first answer. Reset before each test. */
let unreadable = false
beforeEach(() => {
  unreadable = false
})

/** The menu page with `commands` added to MenuService; GetMenu answers `menus` in turn (the last one repeats). */
async function menuPage(
  grants: { global: readonly PermissionCode[]; atBranch?: readonly PermissionCode[] },
  commands: object = {},
  menus = [menuFixture()],
  branches: object[] = [Q1],
  onBranches: () => void = () => undefined,
) {
  let loads = 0
  // The lists follow the menu GetMenu answered last.
  let current = menus[0] ?? menuFixture()
  const app = await renderStaff('/operations/menu', grants, (router) => {
    router.service(BranchService, {
      listBranches: () => {
        onBranches()
        return { branches }
      },
    })
    router.service(MenuService, {
      getMenu: () => {
        if (unreadable && loads > 0) refused(Code.Internal)()
        current = menus[Math.min(loads++, menus.length - 1)] ?? menuFixture()
        return current
      },
      ...menuLists(() => current),
      ...commands,
    })
  })
  await findBy(app, () => {
    expect(hasText(app.root, 'Cà phê sữa')).toBe(true)
  })
  return app
}

describe('MenuPage', () => {
  it('lists categories in order with their items, sizes, statuses and the modifier groups', async () => {
    const app = await menuPage(MANAGER)
    expect(texts(app.root, 'main h2, vs-panel h2, section h2')).toEqual(['Cà phê', 'Trà', 'Nhóm tùy chọn'])
    const coffee = tableByCaption(app.root, 'Cà phê')
    expect(rowTexts(coffee)).toEqual([
      'Cà phê sữa | M | 29.000 | Đang bán | Chi tiết',
      ' | L | 35.000 | Ngừng bán | ',
      'Bạc xỉu | Một cỡ | 30.000 | Ngừng bán | Chi tiết',
    ])
    expect(byText(coffee, 'a', 'Cà phê sữa').getAttribute('href')).toBe('/operations/menu/items/i-1')
    const groups = tableByCaption(app.root, 'Nhóm tùy chọn')
    expect(rowTexts(groups)).toEqual([
      'Topping | Không bắt buộc, tối đa 2 | Trân châu 5.000 · Thạch 6.000 (ngừng bán) | Đang bán | Chi tiết',
      'Đường | Chọn đúng 1 | Ít đường 0 | Ngừng bán | Chi tiết',
    ])
    expect(hasText(app.root, 'Danh mục chưa có món')).toBe(true)
    expect(byText(app.root, 'a', 'Thêm nhóm tùy chọn').getAttribute('href')).toBe('/operations/menu/modifier-groups/new')
  })

  it('links to the menu of the only branch the user may open', async () => {
    const app = await menuPage({ global: [P.branchesRead], atBranch: [P.menuRead] }, {}, undefined, [Q1, Q2])
    const link = await findBy(app, () => byText(app.root, 'a', 'Thiết lập món bán theo chi nhánh Q1 · Quận 1'))
    expect(link.getAttribute('href')).toBe('/operations/branches/Q1/menu')
    expect(document.getElementById('branch-menu-picker')).toBeNull()
  })

  it('offers a searchable picker over several branches and opens the chosen menu', async () => {
    const app = await menuPage({ global: [P.branchesRead, P.menuRead] }, {}, undefined, [Q1, Q2])
    const search = await findBy(app, () => fieldByLabel(app.root, 'Thiết lập món bán theo chi nhánh'))
    search.click()
    await type(app, search, 'thu duc')
    const option = await findBy(app, () => byText(document.body, '[role="option"]', 'TD · Thủ Đức'))
    expect(texts(document.body, '[role="option"]')).toEqual(['TD · Thủ Đức'])
    await click(app, option)
    await findBy(app, () => {
      expect(TestBed.inject(Router).url).toBe('/operations/branches/TD/menu')
    })
  })

  it('offers no branch menu without a branch the user may open', async () => {
    const calls: string[] = []
    const app = await menuPage({ global: [P.menuRead] }, {}, undefined, [Q1, Q2], () => calls.push('listBranches'))
    expect(hasText(app.root, 'Thiết lập món bán theo chi nhánh')).toBe(false)
    expect(calls).toEqual([])
  })

  it('shows the sizes of an item as one group, and no pages for a category that fits one', async () => {
    const app = await menuPage(MANAGER)
    const coffee = part(app.root, 'section[aria-labelledby="category-c-1"]')
    expect(coffee.querySelector('nav[aria-label="Phân trang"]')).toBeNull()
    // A line below the last size of an item only.
    const sizes = menuFixture().items.filter(({ categoryId }) => categoryId === 'c-1')
    const grouped = sizes.flatMap(({ variants }) => variants.map((_, index) => index < variants.length - 1))
    expect(grouped).toContain(true)
    expect([...coffee.querySelectorAll('tbody tr')].map((row) => row.className.includes('border-b-0'))).toEqual(grouped)
  })

  it("pages through a category's items with the token of the page before", async () => {
    const [milk, bacXiu] = menuFixture().items
    const items = pagedAnswer([{ items: [milk] }, { items: [bacXiu] }])
    const app = await menuPage(MANAGER, { listMenuItems: items.answer })
    const coffee = part(app.root, 'section[aria-labelledby="category-c-1"]')
    expect(coffee.querySelector('nav[aria-label="Phân trang"]')).not.toBeNull()
    expect(hasText(coffee, 'Bạc xỉu')).toBe(false)
    await nextPage(app, coffee)
    await findBy(app, () => {
      expect(hasText(coffee, 'Bạc xỉu')).toBe(true)
    })
    expect(hasText(coffee, 'Cà phê sữa')).toBe(false)
    expect(hasText(coffee, 'Trang 2')).toBe(true)
    expect(items.requests.filter((request) => request.pageToken === 'page-1')).toEqual([{ pageToken: 'page-1', pageSize: 25 }])
  })

  it('pages through the modifier groups with the token of the page before', async () => {
    const [topping, sugar] = menuFixture().modifierGroups
    const groups = pagedAnswer([{ modifierGroups: [topping] }, { modifierGroups: [sugar] }])
    const app = await menuPage(MANAGER, { listModifierGroups: groups.answer })
    const panel = part(app.root, 'vs-modifier-groups-panel')
    await findBy(app, () => {
      expect(hasText(panel, 'Topping')).toBe(true)
    })
    await nextPage(app, panel)
    await findBy(app, () => {
      expect(rowTexts(tableByCaption(panel, 'Nhóm tùy chọn'))).toEqual(['Đường | Chọn đúng 1 | Ít đường 0 | Ngừng bán | Chi tiết'])
    })
    expect(groups.requests).toEqual([
      { pageToken: '', pageSize: 25 },
      { pageToken: 'page-1', pageSize: 25 },
    ])
  })

  it('offers no change to a user who only reads the menu', async () => {
    const app = await menuPage({ global: [P.menuRead] })
    expect(hasText(app.root, 'Thêm danh mục')).toBe(false)
    expect(hasText(app.root, 'Thêm món')).toBe(false)
    expect(app.root.querySelectorAll('vs-status-toggle')).toHaveLength(0)
  })

  it('adds a category once its name is valid', async () => {
    const { sent, answer } = recorder()
    const app = await menuPage(MANAGER, { createMenuCategory: answer('create', { category: { id: 'c-3', name: 'Bánh' } }) })
    await click(app, byText(app.root, 'button', 'Thêm danh mục'))
    const dialog = await dialogNamed(app, 'Thêm danh mục')
    expect(dialog.querySelector('#category-position')).toBeNull()
    await click(app, byText(dialog, 'button', 'Thêm danh mục'))
    expect(hasText(dialog, 'Vui lòng nhập trường này.')).toBe(true)
    await type(app, fieldByLabel(dialog, 'Tên danh mục'), ' Bánh ')
    await click(app, byText(dialog, 'button', 'Thêm danh mục'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã thêm danh mục.')).toBe(true)
    })
    expect(sent['create']).toEqual([expect.objectContaining({ name: 'Bánh' })])
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('locks the name and position while a category is added or saved', async () => {
    const added = held({ category: { id: 'c-3', name: 'Bánh' } })
    const saved = held({ category: { id: 'c-1' } })
    const app = await menuPage(MANAGER, { createMenuCategory: added.answer, updateMenuCategory: saved.answer })
    await click(app, byText(app.root, 'button', 'Thêm danh mục'))
    const creating = await dialogNamed(app, 'Thêm danh mục')
    const name = fieldByLabel(creating, 'Tên danh mục')
    await type(app, name, 'Bánh')
    await click(app, byText(creating, 'button', 'Thêm danh mục'))
    await findBy(app, () => {
      expect(fieldsetOf(name).disabled).toBe(true)
    })
    added.release()
    await findBy(app, () => {
      expect(document.querySelector('[role="dialog"]')).toBeNull()
    })

    await click(app, byText(app.root, 'button', 'Sửa danh mục Cà phê'))
    const editing = await dialogNamed(app, 'Sửa danh mục')
    const position = fieldByLabel(editing, 'Thứ tự')
    await type(app, position, '2')
    await click(app, byText(editing, 'button', 'Lưu thay đổi'))
    await findBy(app, () => {
      expect(fieldsetOf(position).disabled).toBe(true)
    })
    expect(fieldsetOf(fieldByLabel(editing, 'Tên danh mục'))).toBe(fieldsetOf(position))
    saved.release()
    await findBy(app, () => {
      expect(document.querySelector('[role="dialog"]')).toBeNull()
    })
  })

  it('renames and moves a category on the version read', async () => {
    const { sent, answer } = recorder()
    const app = await menuPage(MANAGER, { updateMenuCategory: answer('update', { category: { id: 'c-1' } }) })
    await click(app, byText(app.root, 'button', 'Sửa danh mục Cà phê'))
    const dialog = await dialogNamed(app, 'Sửa danh mục')
    const position = fieldByLabel(dialog, 'Thứ tự') as HTMLInputElement
    expect(position.value).toBe('1')
    await type(app, position, '0')
    await click(app, byText(dialog, 'button', 'Lưu thay đổi'))
    expect(hasText(dialog, 'Nhập số từ 1 đến 1000.')).toBe(true)
    await type(app, position, '5')
    await type(app, fieldByLabel(dialog, 'Tên danh mục'), 'Cà phê phin')
    await click(app, byText(dialog, 'button', 'Lưu thay đổi'))
    await findBy(app, () => {
      expect(sent['update']).toEqual([
        expect.objectContaining({ categoryId: 'c-1', name: 'Cà phê phin', position: 5, expectedVersion: 3n }),
      ])
    })
  })

  it('keeps the edit and says so when the category changed elsewhere', async () => {
    const changed = menuFixture()
    changed.categories[1] = { id: 'c-1', name: 'Cà phê Việt', position: 1, active: true, version: 4n }
    const { sent, answer } = recorder()
    const app = await menuPage(MANAGER, { updateMenuCategory: answer('update', refused(Code.Aborted)) }, [menuFixture(), changed])
    await click(app, byText(app.root, 'button', 'Sửa danh mục Cà phê'))
    const dialog = await dialogNamed(app, 'Sửa danh mục')
    await type(app, fieldByLabel(dialog, 'Tên danh mục'), 'Cà phê pha phin')
    await click(app, byText(dialog, 'button', 'Lưu thay đổi'))
    await findBy(app, () => {
      expect(hasText(dialog, 'Đã được người khác thay đổi')).toBe(true)
    })
    expect(hasText(dialog, 'Thực đơn vừa được thay đổi ở nơi khác.')).toBe(true)
    expect(sent['update']).toHaveLength(1)
    await click(app, byText(dialog, 'button', 'Bỏ thay đổi của tôi'))
    expect((fieldByLabel(dialog, 'Tên danh mục') as HTMLInputElement).value).toBe('Cà phê Việt')
    await click(app, byText(dialog, 'button', 'Hủy'))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('keeps editing a category the menu cannot read again, instead of adding one', async () => {
    const { sent, answer } = recorder()
    const app = await menuPage(MANAGER, {
      updateMenuCategory: answer('update', refused(Code.Unavailable)),
      createMenuCategory: answer('create', { category: { id: 'c-9' } }),
    })
    // The refresh after the failed update fails too: the category is no longer in the page's data.
    unreadable = true
    await click(app, byText(app.root, 'button', 'Sửa danh mục Cà phê'))
    const dialog = await dialogNamed(app, 'Sửa danh mục')
    await type(app, fieldByLabel(dialog, 'Tên danh mục'), 'Cà phê phin')
    await click(app, byText(dialog, 'button', 'Lưu thay đổi'))
    await findBy(app, () => {
      expect(hasText(dialog, 'Chưa đọc lại được danh mục này.')).toBe(true)
    })
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Sửa danh mục')
    const submit = byText(dialog, 'button', 'Lưu thay đổi') as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    dialog.querySelector('form')?.requestSubmit()
    await app.stable()
    expect(sent['update']).toHaveLength(1)
    expect(sent['create']).toBeUndefined()
  })

  it('claims no reload when a refused category save cannot read the menu again', async () => {
    const app = await menuPage(MANAGER, { updateMenuCategory: refused(Code.Aborted) })
    unreadable = true
    await click(app, byText(app.root, 'button', 'Sửa danh mục Cà phê'))
    const dialog = await dialogNamed(app, 'Sửa danh mục')
    await type(app, fieldByLabel(dialog, 'Tên danh mục'), 'Cà phê phin')
    await click(app, byText(dialog, 'button', 'Lưu thay đổi'))
    await findBy(app, () => {
      expect(hasText(dialog, 'Chưa đọc lại được danh mục này.')).toBe(true)
    })
    expect(hasText(dialog, 'Thực đơn vừa được thay đổi ở nơi khác.')).toBe(true)
    expect(hasText(dialog, 'tải lại:')).toBe(false)
    expect(hasText(dialog, 'đã được tải lại')).toBe(false)
  })

  it('says so when every category position is taken', async () => {
    const app = await menuPage(MANAGER, { createMenuCategory: refused(Code.FailedPrecondition) })
    await click(app, byText(app.root, 'button', 'Thêm danh mục'))
    const dialog = await dialogNamed(app, 'Thêm danh mục')
    await type(app, fieldByLabel(dialog, 'Tên danh mục'), 'Bánh')
    await click(app, byText(dialog, 'button', 'Thêm danh mục'))
    await findBy(app, () => {
      expect(hasText(dialog, 'Danh mục đã dùng hết vị trí (tối đa 1000).')).toBe(true)
    })
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  })

  it('closes the confirmation once the refreshed category already has the status asked for', async () => {
    const stopped = menuFixture()
    stopped.categories[1] = { ...stopped.categories[1], active: false, version: 4n } as (typeof stopped.categories)[1]
    const { sent, answer } = recorder()
    // The stop is committed but its answer is lost; the refresh shows the category stopped.
    const app = await menuPage(MANAGER, { setMenuCategoryActive: answer('status', refused(Code.Unavailable)) }, [menuFixture(), stopped])
    await click(app, byText(app.root, 'button', 'Ngừng bán danh mục Cà phê'))
    const dialog = await dialogNamed(app, 'Ngừng bán danh mục Cà phê?', 'alertdialog')
    await click(app, byText(dialog, 'button', 'Ngừng bán'))
    await findBy(app, () => {
      expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    })
    expect(byText(app.root, 'button', 'Bán lại danh mục Cà phê')).toBeTruthy()
    expect(sent['status']).toEqual([expect.objectContaining({ categoryId: 'c-1', active: false })])
  })

  it('stops and resumes a category after confirmation, showing a refusal in the dialog', async () => {
    let refuse = true
    const { sent, answer } = recorder()
    const app = await menuPage(MANAGER, {
      setMenuCategoryActive: answer('status', () => {
        if (refuse) refused(Code.FailedPrecondition)()
        return { category: { id: 'c-1' } }
      }),
    })
    await click(app, byText(app.root, 'button', 'Ngừng bán danh mục Cà phê'))
    const dialog = await dialogNamed(app, 'Ngừng bán danh mục Cà phê?', 'alertdialog')
    await click(app, byText(dialog, 'button', 'Ngừng bán'))
    await findBy(app, () => {
      expect(hasText(dialog, 'Không thể thực hiện thao tác ở trạng thái hiện tại.')).toBe(true)
    })
    refuse = false
    await click(app, byText(dialog, 'button', 'Ngừng bán'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã ngừng bán danh mục.')).toBe(true)
    })
    expect(sent['status']).toEqual([
      expect.objectContaining({ categoryId: 'c-1', active: false, expectedVersion: 3n }),
      expect.objectContaining({ categoryId: 'c-1', active: false, expectedVersion: 3n }),
    ])
    await click(app, byText(app.root, 'button', 'Bán lại danh mục Trà'))
    const resume = await dialogNamed(app, 'Bán lại danh mục Trà?', 'alertdialog')
    await click(app, byText(resume, 'button', 'Hủy'))
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  })
})
