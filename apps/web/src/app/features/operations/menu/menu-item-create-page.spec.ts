import { Code } from '@connectrpc/connect'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { beforeAll, describe, expect, it } from 'vitest'
import { choose, menuFixture, recorder, refused, renderStaff } from '../../../../testing/operations-menu'
import {
  byText,
  click,
  fieldByLabel,
  findBy,
  hasText,
  PRELOAD_TIMEOUT_MS,
  preloadApp,
  type RenderedApp,
  type,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

async function createPage(commands: object = {}, menu = menuFixture()) {
  const app = await renderStaff('/operations/menu/items/new', { global: [P.menuRead, P.menuManage] }, (router) => {
    router.service(MenuService, { getMenu: () => menu, ...commands })
  })
  await findBy(app, () => {
    expect(app.root.querySelector('form, vs-empty-state')).not.toBeNull()
  })
  return app
}

const input = (app: RenderedApp, label: string) => fieldByLabel(app.root, label) as HTMLInputElement
const submit = (app: RenderedApp) => click(app, byText(app.root, 'button', 'Thêm món'))

describe('MenuItemCreatePage', () => {
  it('adds an item with two sizes once it is valid, then returns to the menu', async () => {
    const { sent, answer } = recorder()
    const app = await createPage({ createMenuItem: answer('create', { item: { id: 'i-9' } }) })
    await submit(app)
    expect(hasText(app.root, 'Chọn danh mục.')).toBe(true)
    expect(sent['create']).toBeUndefined()
    await choose(app, fieldByLabel(app.root, 'Danh mục'), 'c-1')
    await type(app, input(app, 'Tên món'), 'Cà phê sữa đá')
    await type(app, input(app, 'Giá cỡ 1 (VND)'), '29.000')
    await type(app, input(app, 'Giá cỡ 2 (VND)'), '35000')
    await submit(app)
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã thêm món vào thực đơn.')).toBe(true)
    })
    expect(sent['create']).toEqual([
      expect.objectContaining({
        categoryId: 'c-1',
        name: 'Cà phê sữa đá',
        variants: [expect.objectContaining({ name: 'M', priceVnd: 29_000n }), expect.objectContaining({ name: 'L', priceVnd: 35_000n })],
      }),
    ])
    await findBy(app, () => {
      expect(app.harness.routeNativeElement?.querySelector('vs-menu-page')).not.toBeNull()
    })
  })

  it('adds a single-size item without a size name and names a duplicate item', async () => {
    const { sent, answer } = recorder()
    const app = await createPage({ createMenuItem: answer('create', refused(Code.AlreadyExists)) })
    const single = byText(app.root, 'label', 'Món chỉ có một cỡ').querySelector('input')
    if (!single) throw new Error('no single-size check box')
    await click(app, single)
    expect(hasText(app.root, 'Tên cỡ 1')).toBe(false)
    await choose(app, fieldByLabel(app.root, 'Danh mục'), 'c-1')
    await type(app, input(app, 'Tên món'), 'Cà phê sữa')
    await type(app, input(app, 'Giá (VND)'), '30.000')
    await submit(app)
    await findBy(app, () => {
      expect(hasText(app.root, 'Tên này đã được dùng. Chọn tên khác.')).toBe(true)
    })
    expect(sent['create']).toEqual([expect.objectContaining({ variants: [expect.objectContaining({ name: '', priceVnd: 30_000n })] })])
  })

  it('asks for a category first when none is on sale', async () => {
    const menu = menuFixture()
    const app = await createPage({}, { ...menu, categories: menu.categories.filter((category) => !category.active) })
    expect(hasText(app.root, 'Chưa có danh mục nào')).toBe(true)
  })
})
