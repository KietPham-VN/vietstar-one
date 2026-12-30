import { Code } from '@connectrpc/connect'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { beforeAll, describe, expect, it } from 'vitest'
import { dialogNamed, fieldsetOf, held, menuFixture, recorder, refused, renderStaff } from '../../../../testing/operations-menu'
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
  type,
} from '../../../../testing/render-app'
import { P, type PermissionCode } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const MANAGER = [P.menuRead, P.menuManage]

async function groupPage(path: string, commands: object = {}, menus = [menuFixture()], codes: readonly PermissionCode[] = MANAGER) {
  let loads = 0
  const app = await renderStaff(`/operations/menu/modifier-groups/${path}`, { global: codes }, (router) => {
    router.service(MenuService, { getMenu: () => menus[Math.min(loads++, menus.length - 1)] ?? menuFixture(), ...commands })
  })
  await findBy(app, () => {
    expect(app.root.querySelector('vs-page-header, vs-empty-state')).not.toBeNull()
  })
  return app
}

const field = (app: RenderedApp, label: string) => fieldByLabel(app.root, label) as HTMLInputElement
const activeBox = (app: RenderedApp, row: number) =>
  byText(app.root, 'label', `Đang bán (tùy chọn ${row})`).querySelector('input') as HTMLElement

describe('ModifierGroupPage', () => {
  it('creates a group once its name, limits and modifiers are valid, then returns to the menu', async () => {
    const { sent, answer } = recorder()
    const app = await groupPage('new', { createModifierGroup: answer('create', { group: { id: 'g-9' } }) })
    expect(hasText(app.root, 'Thêm nhóm tùy chọn')).toBe(true)
    await click(app, byText(app.root, 'button', 'Thêm nhóm'))
    expect(hasText(app.root, 'Vui lòng nhập trường này.')).toBe(true)
    expect(sent['create']).toBeUndefined()
    await type(app, field(app, 'Tên nhóm'), 'Mức đá')
    await type(app, field(app, 'Chọn tối thiểu'), '1')
    await type(app, field(app, 'Tên tùy chọn 1'), 'Ít đá')
    await click(app, byText(app.root, 'button', 'Thêm tùy chọn'))
    await type(app, field(app, 'Tên tùy chọn 2'), 'Không đá')
    await type(app, field(app, 'Giá tùy chọn 2 (VND)'), '1.000')
    await click(app, byText(app.root, 'button', 'Thêm nhóm'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã thêm nhóm tùy chọn.')).toBe(true)
    })
    expect(sent['create']).toEqual([
      expect.objectContaining({
        name: 'Mức đá',
        minSelected: 1,
        maxSelected: 1,
        modifiers: [
          expect.objectContaining({ name: 'Ít đá', priceVnd: 0n }),
          expect.objectContaining({ name: 'Không đá', priceVnd: 1000n }),
        ],
      }),
    ])
    await findBy(app, () => {
      expect(app.harness.routeNativeElement?.querySelector('vs-menu-page')).not.toBeNull()
    })
  })

  it('names a duplicate group name', async () => {
    const app = await groupPage('new', { createModifierGroup: refused(Code.AlreadyExists) })
    await type(app, field(app, 'Tên nhóm'), 'Topping')
    await type(app, field(app, 'Tên tùy chọn 1'), 'Trân châu')
    await click(app, byText(app.root, 'button', 'Thêm nhóm'))
    await findBy(app, () => {
      expect(hasText(app.root, 'Tên này đã được dùng. Chọn tên khác.')).toBe(true)
    })
  })

  it('checks the limits against the modifiers on sale', async () => {
    const app = await groupPage('g-1')
    await type(app, field(app, 'Chọn tối đa'), '0')
    await type(app, field(app, 'Chọn tối thiểu'), 'x')
    await type(app, field(app, 'Tên tùy chọn 2'), 'trân châu')
    await click(app, byText(app.root, 'button', 'Lưu thay đổi'))
    expect(hasText(app.root, 'Nhập số từ 1 đến 10.')).toBe(true)
    expect(hasText(app.root, 'Nhập số từ 0 đến 10.')).toBe(true)
    expect(hasText(app.root, 'Tên tùy chọn bị trùng.')).toBe(true)
    await type(app, field(app, 'Tên tùy chọn 2'), 'Thạch')
    await type(app, field(app, 'Chọn tối đa'), '2')
    await type(app, field(app, 'Chọn tối thiểu'), '3')
    expect(hasText(app.root, 'Số tối thiểu không được lớn hơn số tối đa.')).toBe(true)
    await type(app, field(app, 'Chọn tối thiểu'), '2')
    expect(hasText(app.root, 'Số tối thiểu lớn hơn số tùy chọn đang bán.')).toBe(true)
  })

  it('sends every modifier by id, a new one without, and the version read', async () => {
    const { sent, answer } = recorder()
    const app = await groupPage('g-1', {
      updateModifierGroup: answer('update', () => ({ group: { ...menuFixture().modifierGroups[0], version: 3n } })),
    })
    expect(field(app, 'Tên nhóm').value).toBe('Topping')
    expect(field(app, 'Chọn tối đa').value).toBe('2')
    await click(app, activeBox(app, 2))
    await click(app, byText(app.root, 'button', 'Thêm tùy chọn'))
    await type(app, field(app, 'Tên tùy chọn 3'), 'Pudding')
    await type(app, field(app, 'Giá tùy chọn 3 (VND)'), '7000')
    await type(app, field(app, 'Chọn tối đa'), '3')
    await click(app, byText(app.root, 'button', 'Lưu thay đổi'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã lưu nhóm tùy chọn.')).toBe(true)
    })
    expect(sent['update']).toEqual([
      expect.objectContaining({
        groupId: 'g-1',
        name: 'Topping',
        minSelected: 0,
        maxSelected: 3,
        expectedVersion: 2n,
        modifiers: [
          expect.objectContaining({ id: 'm-1', name: 'Trân châu', priceVnd: 5000n, active: true }),
          expect.objectContaining({ id: 'm-2', name: 'Thạch', priceVnd: 6000n, active: true }),
          expect.objectContaining({ id: '', name: 'Pudding', priceVnd: 7000n, active: true }),
        ],
      }),
    ])
  })

  it('keeps the edits when the group changed elsewhere', async () => {
    const changed = menuFixture()
    changed.modifierGroups[0] = { ...changed.modifierGroups[0], name: 'Topping thêm', version: 3n } as (typeof changed.modifierGroups)[0]
    const app = await groupPage('g-1', { updateModifierGroup: refused(Code.Aborted) }, [menuFixture(), changed])
    await type(app, field(app, 'Tên nhóm'), 'Topping mới')
    await click(app, byText(app.root, 'button', 'Lưu thay đổi'))
    await findBy(app, () => {
      expect(hasText(app.root, 'Đã được người khác thay đổi')).toBe(true)
    })
    expect(field(app, 'Tên nhóm').value).toBe('Topping mới')
  })

  it('resumes a stopped group on the version read', async () => {
    const { sent, answer } = recorder()
    const app = await groupPage('g-2', { setModifierGroupActive: answer('status', { group: {} }) })
    await click(app, byText(app.root, 'button', 'Bán lại nhóm Đường'))
    await click(app, byText(await dialogNamed(app, 'Bán lại nhóm Đường?', 'alertdialog'), 'button', 'Bán lại'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã bán lại nhóm tùy chọn.')).toBe(true)
    })
    expect(sent['status']).toEqual([expect.objectContaining({ groupId: 'g-2', active: true, expectedVersion: 1n })])
  })

  it('locks the fields while an edited group is saved', async () => {
    const { answer } = recorder()
    const saved = held({ group: { ...menuFixture().modifierGroups[0], name: 'Topping mới', version: 3n } })
    const app = await groupPage('g-1', { updateModifierGroup: answer('update', saved.answer) })
    const fields = fieldsetOf(field(app, 'Tên nhóm'))
    expect(checkboxNamed(app.root, 'Đang bán (tùy chọn 1)').disabled).toBe(false)
    await type(app, field(app, 'Tên nhóm'), 'Topping mới')
    await click(app, byText(app.root, 'button', 'Lưu thay đổi'))
    await findBy(app, () => {
      expect(fields.disabled).toBe(true)
    })
    expect(checkboxNamed(app.root, 'Đang bán (tùy chọn 1)').disabled).toBe(true)
    saved.release()
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã lưu nhóm tùy chọn.')).toBe(true)
    })
    expect(fields.disabled).toBe(false)
  })

  it('locks the fields while a new group is added', async () => {
    const { answer } = recorder()
    const added = held({ group: { id: 'g-9' } })
    const app = await groupPage('new', { createModifierGroup: answer('create', added.answer) })
    const fields = fieldsetOf(field(app, 'Tên nhóm'))
    await type(app, field(app, 'Tên nhóm'), 'Mức đá')
    await type(app, field(app, 'Tên tùy chọn 1'), 'Ít đá')
    await click(app, byText(app.root, 'button', 'Thêm nhóm'))
    await findBy(app, () => {
      expect(fields.disabled).toBe(true)
    })
    added.release()
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã thêm nhóm tùy chọn.')).toBe(true)
    })
  })

  it('is read-only without operations.menu.manage', async () => {
    const reader = await groupPage('g-1', {}, [menuFixture()], [P.menuRead])
    expect(reader.root.querySelector('fieldset[disabled]')).not.toBeNull()
    expect(checkboxNamed(reader.root, 'Đang bán (tùy chọn 1)').disabled).toBe(true)
    expect(hasText(reader.root, 'Lưu thay đổi')).toBe(false)
    expect(hasText(reader.root, 'Bán lại')).toBe(false)
  })

  it('names a group that is not in the menu', async () => {
    const app = await groupPage('gone')
    expect(hasText(app.root, 'Không tìm thấy nhóm tùy chọn')).toBe(true)
  })
})
