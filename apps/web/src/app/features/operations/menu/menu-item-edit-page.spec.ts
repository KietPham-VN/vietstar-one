import { Code, ConnectError } from '@connectrpc/connect'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  choose,
  dialogNamed,
  fieldsetOf,
  held,
  menuFixture,
  part,
  recorder,
  refused,
  renderStaff,
} from '../../../../testing/operations-menu'
import {
  byText,
  checkboxNamed,
  click,
  fieldByLabel,
  findBy,
  hasText,
  PRELOAD_TIMEOUT_MS,
  preloadApp,
  type RenderedApp,
  texts,
  type,
} from '../../../../testing/render-app'
import { P, type PermissionCode } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const MANAGER = [P.menuRead, P.menuManage]

/** The item page of `itemId`; GetMenu answers `menus` in turn (the last one repeats). */
async function itemPage(codes: readonly PermissionCode[], commands: object = {}, menus = [menuFixture()], itemId = 'i-1') {
  let loads = 0
  const app = await renderStaff(`/operations/menu/items/${itemId}`, { global: codes }, (router) => {
    router.service(MenuService, { getMenu: () => menus[Math.min(loads++, menus.length - 1)] ?? menuFixture(), ...commands })
  })
  await findBy(app, () => {
    expect(app.root.querySelector('vs-query-state vs-page-header, vs-empty-state')).not.toBeNull()
  })
  return app
}

const input = (app: RenderedApp, label: string) => fieldByLabel(app.root, label) as HTMLInputElement

describe('MenuItemEditPage', () => {
  it('sends every size by id, a new size without one, and the version read', async () => {
    const { sent, answer } = recorder()
    const saved = menuFixture().items[0]
    const app = await itemPage(MANAGER, {
      updateMenuItem: answer('update', () => ({ item: { ...saved, name: 'Cà phê sữa đá', version: 5n } })),
    })
    expect(input(app, 'Tên món').value).toBe('Cà phê sữa')
    expect(input(app, 'Giá cỡ 2 (VND)').value).toBe('35.000')
    expect(byText(app.root, 'label', 'Đang bán (cỡ 2)').querySelector('input')?.checked).toBe(false)
    await type(app, input(app, 'Tên món'), 'Cà phê sữa đá ')
    await type(app, input(app, 'Giá cỡ 2 (VND)'), '36000')
    await click(app, byText(app.root, 'label', 'Đang bán (cỡ 2)').querySelector('input') as HTMLElement)
    await click(app, byText(app.root, 'button', 'Thêm cỡ'))
    await type(app, input(app, 'Tên cỡ 3'), 'XL')
    await type(app, input(app, 'Giá cỡ 3 (VND)'), '40.000')
    await click(app, byText(app.root, 'button', 'Lưu thay đổi'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã lưu món.')).toBe(true)
    })
    expect(sent['update']).toEqual([
      expect.objectContaining({
        itemId: 'i-1',
        categoryId: 'c-1',
        name: 'Cà phê sữa đá',
        expectedVersion: 4n,
        variants: [
          expect.objectContaining({ id: 'v-1', name: 'M', priceVnd: 29_000n, active: true }),
          expect.objectContaining({ id: 'v-2', name: 'L', priceVnd: 36_000n, active: true }),
          expect.objectContaining({ id: '', name: 'XL', priceVnd: 40_000n, active: true }),
        ],
      }),
    ])
    expect(hasText(app.root, 'Đã được người khác thay đổi')).toBe(false)
  })

  it('refuses a draft without a size on sale, a name or a valid price, and removes a new size', async () => {
    const { sent, answer } = recorder()
    const app = await itemPage(MANAGER, { updateMenuItem: answer('update', { item: {} }) })
    await click(app, byText(app.root, 'label', 'Đang bán (cỡ 1)').querySelector('input') as HTMLElement)
    await type(app, input(app, 'Tên món'), ' ')
    await type(app, input(app, 'Giá cỡ 1 (VND)'), '29,5')
    await click(app, byText(app.root, 'button', 'Thêm cỡ'))
    await click(app, byText(app.root, 'button', 'Bỏ cỡ 3'))
    await choose(app, fieldByLabel(app.root, 'Danh mục'), '')
    await click(app, byText(app.root, 'button', 'Lưu thay đổi'))
    expect(hasText(app.root, 'Giữ ít nhất một cỡ đang bán.')).toBe(true)
    expect(hasText(app.root, 'Vui lòng nhập trường này.')).toBe(true)
    expect(hasText(app.root, 'Chọn danh mục.')).toBe(true)
    expect(hasText(app.root, 'Nhập giá từ 0 đến 100.000.000, ví dụ 29.000.')).toBe(true)
    expect(app.root.querySelector('#size-name-2')).toBeNull()
    expect(sent['update']).toBeUndefined()
  })

  it('keeps the edits when the item changed elsewhere, until they are discarded', async () => {
    const { answer } = recorder()
    const changed = menuFixture()
    changed.items[0] = { ...changed.items[0], name: 'Cà phê sữa nóng', version: 5n } as (typeof changed.items)[0]
    const app = await itemPage(MANAGER, { updateMenuItem: answer('update', refused(Code.Aborted)) }, [menuFixture(), changed])
    await type(app, input(app, 'Tên món'), 'Cà phê sữa Sài Gòn')
    await click(app, byText(app.root, 'button', 'Lưu thay đổi'))
    await findBy(app, () => {
      expect(hasText(app.root, 'Đã được người khác thay đổi')).toBe(true)
    })
    expect(hasText(app.root, 'Thực đơn vừa được thay đổi ở nơi khác.')).toBe(true)
    expect(input(app, 'Tên món').value).toBe('Cà phê sữa Sài Gòn')
    await click(app, byText(app.root, 'button', 'Bỏ thay đổi của tôi'))
    expect(input(app, 'Tên món').value).toBe('Cà phê sữa nóng')
  })

  it('stops the item on the version read, after confirmation', async () => {
    const { sent, answer } = recorder()
    const app = await itemPage(MANAGER, { setMenuItemActive: answer('status', { item: {} }) })
    await click(app, byText(app.root, 'button', 'Ngừng bán món Cà phê sữa'))
    const dialog = await dialogNamed(app, 'Ngừng bán món Cà phê sữa?', 'alertdialog')
    await click(app, byText(dialog, 'button', 'Ngừng bán'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã ngừng bán món.')).toBe(true)
    })
    expect(sent['status']).toEqual([expect.objectContaining({ itemId: 'i-1', active: false, expectedVersion: 4n })])
  })

  it('resumes a stopped item whose only size has no name', async () => {
    const { sent, answer } = recorder()
    const app = await itemPage(MANAGER, { setMenuItemActive: answer('status', { item: {} }) }, [menuFixture()], 'i-2')
    expect(input(app, 'Tên cỡ 1').value).toBe('')
    await click(app, byText(app.root, 'button', 'Bán lại món Bạc xỉu'))
    await click(app, byText(await dialogNamed(app, 'Bán lại món Bạc xỉu?', 'alertdialog'), 'button', 'Bán lại'))
    await findBy(app, () => {
      expect(sent['status']).toEqual([expect.objectContaining({ itemId: 'i-2', active: true, expectedVersion: 1n })])
    })
  })

  it('orders, removes and adds modifier groups, then saves them on the version read', async () => {
    const { sent, answer } = recorder()
    const menu = menuFixture()
    menu.modifierGroups.push({ ...menu.modifierGroups[0], id: 'g-3', name: 'Đá', modifiers: [] } as (typeof menu.modifierGroups)[0])
    const app = await itemPage(
      MANAGER,
      { setItemModifierGroups: answer('groups', () => ({ item: { ...menu.items[0], modifierGroupIds: ['g-3', 'g-1'], version: 5n } })) },
      [menu],
    )
    const save = byText(app.root, 'button', 'Lưu nhóm tùy chọn') as HTMLButtonElement
    expect(save.disabled).toBe(true)
    // The stopped group Đường is not offered.
    expect(texts(app.root, '#item-group-add option')).toEqual(['Chọn nhóm', 'Đá'])
    await choose(app, fieldByLabel(app.root, 'Nhóm tùy chọn để thêm'), 'g-3')
    await click(app, byText(app.root, 'button', 'Thêm nhóm'))
    await click(app, byText(app.root, 'button', 'Đưa Đá lên trước'))
    expect(texts(app.root, 'ol[aria-label="Nhóm tùy chọn của món"] a')).toEqual(['Đá', 'Topping'])
    await click(app, byText(app.root, 'button', 'Đưa Đá xuống sau'))
    await click(app, byText(app.root, 'button', 'Bỏ nhóm Topping'))
    await click(app, byText(app.root, 'button', 'Thêm nhóm'))
    expect(texts(app.root, 'ol[aria-label="Nhóm tùy chọn của món"] a')).toEqual(['Đá'])
    await choose(app, fieldByLabel(app.root, 'Nhóm tùy chọn để thêm'), 'g-1')
    await click(app, byText(app.root, 'button', 'Thêm nhóm'))
    await click(app, save)
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã lưu nhóm tùy chọn của món.')).toBe(true)
    })
    expect(sent['groups']).toEqual([expect.objectContaining({ itemId: 'i-1', groupIds: ['g-3', 'g-1'], expectedVersion: 4n })])
  })

  it('locks the fields while the item is saved, so nothing typed meanwhile is lost', async () => {
    const { answer } = recorder()
    const saved = held({ item: { ...menuFixture().items[0], name: 'Cà phê sữa đá', version: 5n } })
    const app = await itemPage(MANAGER, { updateMenuItem: answer('update', saved.answer) })
    const fields = fieldsetOf(input(app, 'Tên món'))
    const onSale = checkboxNamed(app.root, 'Đang bán (cỡ 1)')
    expect(onSale.disabled).toBe(false)
    await type(app, input(app, 'Tên món'), 'Cà phê sữa đá')
    await click(app, byText(app.root, 'button', 'Lưu thay đổi'))
    await findBy(app, () => {
      expect(fields.disabled).toBe(true)
    })
    // NG-ZORRO's checkbox is not locked by the fieldset around it.
    expect(onSale.disabled).toBe(true)
    saved.release()
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã lưu món.')).toBe(true)
    })
    expect(fields.disabled).toBe(false)
  })

  it('locks adding, removing and ordering groups while they are saved', async () => {
    const { answer } = recorder()
    const saved = held({ item: { ...menuFixture().items[0], modifierGroupIds: [], version: 5n } })
    const app = await itemPage(MANAGER, { setItemModifierGroups: answer('groups', saved.answer) })
    const groups = fieldsetOf(byText(app.root, 'button', 'Bỏ nhóm Topping'))
    await click(app, byText(app.root, 'button', 'Bỏ nhóm Topping'))
    await click(app, byText(app.root, 'button', 'Lưu nhóm tùy chọn'))
    await findBy(app, () => {
      expect(groups.disabled).toBe(true)
    })
    expect(groups.contains(fieldByLabel(app.root, 'Nhóm tùy chọn để thêm'))).toBe(true)
    saved.release()
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã lưu nhóm tùy chọn của món.')).toBe(true)
    })
    expect(groups.disabled).toBe(false)
  })

  it('keeps the unsaved group order when the menu cannot be read again, and after a retry', async () => {
    let failing = false
    let loads = 0
    const saved = menuFixture().items[0]
    const app = await renderStaff('/operations/menu/items/i-1', { global: MANAGER }, (router) => {
      router.service(MenuService, {
        getMenu: () => {
          loads++
          if (failing) refused(Code.Internal)()
          return menuFixture()
        },
        updateMenuItem: () => {
          // The details are saved; the refresh that follows fails.
          failing = true
          return { item: { ...saved, name: 'Cà phê sữa đá', version: 5n } }
        },
      })
    })
    await findBy(app, () => byText(app.root, 'button', 'Bỏ nhóm Topping'))
    await click(app, byText(app.root, 'button', 'Bỏ nhóm Topping'))
    await type(app, input(app, 'Tên món'), 'Cà phê sữa đá')
    await click(app, byText(app.root, 'button', 'Lưu thay đổi'))
    await findBy(app, () => {
      expect(hasText(app.root, 'Thử lại')).toBe(true)
    })
    const groups = part(app.root, 'ol[aria-label="Nhóm tùy chọn của món"]')
    expect(groups.querySelectorAll('li')).toHaveLength(0)
    expect((byText(app.root, 'button', 'Lưu nhóm tùy chọn') as HTMLButtonElement).disabled).toBe(false)
    failing = false
    const before = loads
    await click(app, byText(app.root, 'button', 'Thử lại'))
    await findBy(app, () => {
      expect(loads).toBeGreaterThan(before)
      expect(hasText(app.root, 'Thử lại')).toBe(false)
    })
    expect(app.root.querySelector('ol[aria-label="Nhóm tùy chọn của món"]')).toBe(groups)
    expect(groups.querySelectorAll('li')).toHaveLength(0)
    expect((byText(app.root, 'button', 'Lưu nhóm tùy chọn') as HTMLButtonElement).disabled).toBe(false)
  })

  it('keeps the draft when a refresh during the save carries another change and the save is refused', async () => {
    const saved = menuFixture().items[0]
    const changed = menuFixture()
    changed.items = changed.items.map((item) =>
      item.id === 'i-1' ? { ...item, name: 'Bạc xỉu', version: 6n, modifierGroupIds: [] } : item,
    )
    let refuse = (): void => undefined
    const app = await itemPage(
      MANAGER,
      {
        updateMenuItem: () =>
          new Promise((_, reject) => {
            refuse = () => {
              reject(new ConnectError('refused', Code.Aborted))
            }
          }),
        setItemModifierGroups: () => ({ item: { ...saved, modifierGroupIds: [], version: 5n } }),
      },
      [menuFixture(), changed],
    )
    await type(app, input(app, 'Tên món'), 'Cà phê sữa đá')
    await click(app, byText(app.root, 'button', 'Lưu thay đổi'))
    // While the save is in flight, saving the groups refreshes the menu with someone else's rename.
    await click(app, byText(app.root, 'button', 'Bỏ nhóm Topping'))
    await click(app, byText(app.root, 'button', 'Lưu nhóm tùy chọn'))
    await findBy(app, () => {
      expect(hasText(app.root, 'Bạc xỉu')).toBe(true)
    })
    refuse()
    await findBy(app, () => {
      expect(hasText(app.root, 'Thực đơn vừa được thay đổi ở nơi khác.')).toBe(true)
    })
    expect(input(app, 'Tên món').value).toBe('Cà phê sữa đá')
    expect(hasText(app.root, 'Đã được người khác thay đổi')).toBe(true)
  })

  it('offers no save after a saved rename whose refresh fails', async () => {
    let failing = false
    const saved = menuFixture().items[0]
    const app = await renderStaff('/operations/menu/items/i-1', { global: MANAGER }, (router) => {
      router.service(MenuService, {
        getMenu: () => {
          if (failing) refused(Code.Internal)()
          return menuFixture()
        },
        updateMenuItem: () => {
          failing = true
          return { item: { ...saved, name: 'Cà phê sữa đá', version: 5n } }
        },
      })
    })
    await findBy(app, () => byText(app.root, 'button', 'Lưu thay đổi'))
    await type(app, input(app, 'Tên món'), 'Cà phê sữa đá')
    await click(app, byText(app.root, 'button', 'Lưu thay đổi'))
    await findBy(app, () => {
      expect(hasText(app.root, 'Thử lại')).toBe(true)
    })
    expect(input(app, 'Tên món').value).toBe('Cà phê sữa đá')
    expect((byText(app.root, 'button', 'Lưu thay đổi') as HTMLButtonElement).disabled).toBe(true)
  })

  it('is read-only without operations.menu.manage', async () => {
    const app = await itemPage([P.menuRead])
    expect(app.root.querySelector('fieldset[disabled]')).not.toBeNull()
    expect(checkboxNamed(app.root, 'Đang bán (cỡ 1)').disabled).toBe(true)
    expect(hasText(app.root, 'Lưu thay đổi')).toBe(false)
    expect(hasText(app.root, 'Lưu nhóm tùy chọn')).toBe(false)
    expect(hasText(app.root, 'Trạng thái')).toBe(false)
    expect(texts(app.root, 'ol[aria-label="Nhóm tùy chọn của món"] li')).toEqual(['Topping'])
  })

  it('names an item that is not in the menu', async () => {
    const app = await itemPage(MANAGER, {}, [menuFixture()], 'gone')
    expect(hasText(app.root, 'Không tìm thấy món')).toBe(true)
  })
})
