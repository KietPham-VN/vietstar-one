import type { MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { type IngredientSchema, IngredientKind, InventoryService } from '@vietstar/api-client/operations/inventory'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { SystemService } from '@vietstar/api-client/system'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  alertDialog,
  allByText,
  byText,
  click,
  currentUser,
  fieldByLabel,
  findBy,
  hasText,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
  renderApp,
  type RenderedApp,
  tableByCaption,
  type,
  gate,
  HELD_WAIT,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'
import { checkPackUnits } from './ingredient-pack-units-dialog'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

type IngredientInit = MessageInitShape<typeof IngredientSchema>
const SUGAR: IngredientInit = {
  id: 'g-1',
  name: 'Đường',
  baseUnit: BaseUnit.GRAM,
  kind: IngredientKind.RAW,
  active: true,
  version: 3n,
  packUnits: [
    { id: 'p-1', name: 'Bao', factor: { milli: 50_000_000n }, active: true },
    { id: 'p-2', name: 'Gói', factor: { milli: 500_000n }, active: false },
  ],
}
const SYRUP: IngredientInit = {
  id: 'g-2',
  name: 'Siro',
  baseUnit: BaseUnit.MILLILITRE,
  kind: IngredientKind.SEMI_FINISHED,
  active: false,
  version: 1n,
}

/** Every request the page sent, by method. */
type Sent = Record<string, Record<string, unknown>[]>

interface Extra {
  /** Requests answered only once the promise settles. */
  hold?: Partial<Record<string, Promise<unknown>>>
  /** The usage check's answer to its `call`-th request (from 0). */
  use?: (ingredientId: string, call: number) => { used: boolean; currentRecipes?: string[] }
  /** The pages of the list, by page token ('' for the first). */
  list?: Record<string, { ingredients: IngredientInit[]; nextPageToken?: string }>
}

const USE: NonNullable<Extra['use']> = (ingredientId) =>
  ingredientId === 'g-1' ? { used: true, currentRecipes: ['Cà phê sữa M', 'Trân châu (Q1)'] } : { used: false }

async function page(codes: string[], fail: Partial<Record<string, ConnectError>> = {}, extra: Extra = {}) {
  const sent: Sent = {}
  let useCalls = 0
  const record = async (method: string, request: object, response: object) => {
    sent[method] = [...(sent[method] ?? []), request as Record<string, unknown>]
    await extra.hold?.[method]
    const failure = fail[method]
    if (failure) throw failure
    return response
  }
  const app = await renderApp('/operations/ingredients', (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser(codes) })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    router.service(InventoryService, {
      listIngredients: (request) => {
        sent['list'] = [...(sent['list'] ?? []), { ...request }]
        return (extra.list ?? { '': { ingredients: [SUGAR, SYRUP] } })[request.pageToken] ?? { ingredients: [] }
      },
      createIngredient: (request) => record('create', request, { ingredient: { id: 'g-9', name: request.name } }),
      updateIngredient: (request) => record('update', request, { ingredient: SUGAR }),
      setIngredientPackUnits: (request) => record('packs', request, { ingredient: SUGAR }),
      setIngredientActive: (request) => record('active', request, { ingredient: SUGAR }),
      getIngredientUse: (request) => record('use', request, (extra.use ?? USE)(request.ingredientId, useCalls++)),
    })
  })
  await findBy(app, () => tableByCaption(app.root, 'Nguyên liệu'))
  return { app, sent }
}

const MANAGER = [P.ingredientsRead, P.ingredientsManage]

/** Picks an option of a native select as a browser does. */
async function choose(app: RenderedApp, label: string, value: string): Promise<void> {
  const select = fieldByLabel(document.body, label) as HTMLSelectElement
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
  await app.stable()
}

/** A button of the open dialog (rendered in the CDK overlay, outside the page). */
const button = (name: string) => byText(document.querySelector('.cdk-overlay-container') ?? document.body, 'button', name)

describe('IngredientsPage', () => {
  it('lists kind, base unit and pack units, read-only without the manage permission', async () => {
    const { app } = await page([P.ingredientsRead])
    const table = tableByCaption(app.root, 'Nguyên liệu')
    expect(hasText(table, 'Bán thành phẩm')).toBe(true)
    expect(hasText(table, 'Bao = 50.000 g')).toBe(true)
    expect(hasText(table, 'Gói = 500 g (ngừng dùng)')).toBe(true)
    expect(hasText(table, 'Không có')).toBe(true)
    expect(app.root.querySelector('button[aria-label="Sửa Đường"]')).toBeNull()
    expect(hasText(app.root, 'Thêm nguyên liệu')).toBe(false)
  })

  it('marks only the action that takes an ingredient out of use as a warning', async () => {
    const { app } = await page(MANAGER)
    const warns = (name: string) => byText(app.root, 'button', name).classList.contains('ant-btn-dangerous')
    expect(['Sửa Đường', 'Đơn vị đóng gói của Đường', 'Ngừng dùng Đường', 'Dùng lại Siro'].map(warns)).toEqual([false, false, true, false])
  })

  it('requests the next page with the first page token, and manages the ingredients shown there', async () => {
    const { app, sent } = await page(
      MANAGER,
      {},
      {
        list: {
          '': { ingredients: [SUGAR], nextPageToken: 'after-sugar' },
          'after-sugar': { ingredients: [SYRUP] },
        },
      },
    )
    expect(sent['list']).toMatchObject([{ pageSize: 25, pageToken: '' }])
    const footer = await findBy(app, () => {
      const nav = app.root.querySelector<HTMLElement>('nav[aria-label="Phân trang"]')
      if (!nav) throw new Error('no footer')
      expect(nav.textContent).toContain('Trang 1')
      return nav
    })
    expect(hasText(tableByCaption(app.root, 'Nguyên liệu'), 'Siro')).toBe(false)
    await click(app, byText(footer, 'button', 'Sau'))
    await findBy(app, () => {
      expect(hasText(tableByCaption(app.root, 'Nguyên liệu'), 'Siro')).toBe(true)
      expect(footer.textContent).toContain('Trang 2')
    })
    expect(hasText(tableByCaption(app.root, 'Nguyên liệu'), 'Đường')).toBe(false)
    expect(sent['list']).toMatchObject([{ pageToken: '' }, { pageSize: 25, pageToken: 'after-sugar' }])
    // The actions work on the page shown.
    await click(app, byText(app.root, 'button', 'Dùng lại Siro'))
    await click(app, byText(await findBy(app, alertDialog), 'button', 'Dùng lại'))
    await findBy(app, () => {
      expect(sent['active']).toEqual([expect.objectContaining({ ingredientId: 'g-2', active: true })])
    })
  })

  it('adds an ingredient with its kind, after the name is checked', async () => {
    const { app, sent } = await page(MANAGER)
    await click(app, byText(app.root, 'button', 'Thêm nguyên liệu'))
    await findBy(app, () => fieldByLabel(document.body, 'Tên nguyên liệu'))
    await click(app, button('Thêm nguyên liệu'))
    expect(hasText(document.body, 'Vui lòng nhập trường này.')).toBe(true)
    await type(app, fieldByLabel(document.body, 'Tên nguyên liệu'), ' Trân châu ')
    await choose(app, 'Loại', String(IngredientKind.SEMI_FINISHED))
    await choose(app, 'Đơn vị cơ bản', String(BaseUnit.PIECE))
    await click(app, button('Thêm nguyên liệu'))
    await findBy(app, () => {
      expect(sent['create']).toEqual([
        expect.objectContaining({ name: 'Trân châu', kind: IngredientKind.SEMI_FINISHED, baseUnit: BaseUnit.PIECE }),
      ])
      expect(document.querySelector('#ingredient-name')).toBeNull()
    })
  })

  it('locks the base unit of an ingredient already used', async () => {
    const { app } = await page(MANAGER)
    await click(app, byText(app.root, 'button', 'Sửa Đường'))
    await findBy(app, () => {
      expect((fieldByLabel(document.body, 'Đơn vị cơ bản') as HTMLSelectElement).disabled).toBe(true)
      expect(hasText(document.body, 'Đã khóa: nguyên liệu đã có tồn kho, công thức hoặc đơn vị đóng gói dùng đơn vị này.')).toBe(true)
    })
  })

  it('keeps the base unit locked until the usage check answers', async () => {
    const check = gate()
    const { app } = await page(MANAGER, {}, { hold: { use: check.promise } })
    // The held check keeps the application busy: wait for the screen without waiting for it to settle.
    byText(app.root, 'button', 'Sửa Siro').click()
    const unit = await vi.waitFor(() => {
      const select = fieldByLabel(document.body, 'Đơn vị cơ bản') as HTMLSelectElement
      expect(select.disabled).toBe(true)
      expect(hasText(document.body, 'Đang kiểm tra nguyên liệu đã được dùng chưa.')).toBe(true)
      return select
    }, HELD_WAIT)
    check.open()
    await findBy(app, () => {
      expect(unit.disabled).toBe(false)
    })
    expect(hasText(document.body, 'Đang kiểm tra nguyên liệu đã được dùng chưa.')).toBe(false)
  })

  it('puts the stored base unit back when a later check finds the ingredient used', async () => {
    const { app, sent } = await page(
      MANAGER,
      { update: new ConnectError('changed', Code.Aborted) },
      { use: (_, call) => ({ used: call > 0 }) },
    )
    await click(app, byText(app.root, 'button', 'Sửa Siro'))
    const unit = await findBy(app, () => {
      const select = fieldByLabel(document.body, 'Đơn vị cơ bản') as HTMLSelectElement
      expect(select.disabled).toBe(false)
      return select
    })
    await choose(app, 'Đơn vị cơ bản', String(BaseUnit.GRAM))
    // The refused save reloads the ingredients and the check, which now says used.
    await click(app, button('Lưu thay đổi'))
    await findBy(app, () => {
      expect(sent['use']).toHaveLength(2)
      expect(unit.disabled).toBe(true)
      expect(unit.value).toBe(String(BaseUnit.MILLILITRE))
    })
  })

  it('locks the form while the change is saved', async () => {
    const saved = gate()
    const { app } = await page(MANAGER, {}, { hold: { update: saved.promise } })
    await click(app, byText(app.root, 'button', 'Sửa Siro'))
    const name = await findBy(app, () => fieldByLabel(document.body, 'Tên nguyên liệu') as HTMLInputElement)
    await type(app, name, 'Siro đường')
    await click(app, button('Lưu thay đổi'))
    await findBy(app, () => {
      expect(name.matches(':disabled')).toBe(true)
      expect(fieldByLabel(document.body, 'Loại').matches(':disabled')).toBe(true)
    })
    saved.open()
    await findBy(app, () => {
      expect(document.querySelector('#ingredient-name')).toBeNull()
    })
  })

  it('edits name, kind and base unit from the version shown, and explains a refused base unit change', async () => {
    const refused = new ConnectError('the base unit is in use by stock, recipes or pack units', Code.FailedPrecondition)
    const { app, sent } = await page(MANAGER, { update: refused })
    await click(app, byText(app.root, 'button', 'Sửa Siro'))
    const name = await findBy(app, () => fieldByLabel(document.body, 'Tên nguyên liệu') as HTMLInputElement)
    expect(name.value).toBe('Siro')
    await type(app, name, 'Siro đường')
    await findBy(app, () => {
      expect((fieldByLabel(document.body, 'Đơn vị cơ bản') as HTMLSelectElement).disabled).toBe(false)
    })
    await choose(app, 'Đơn vị cơ bản', String(BaseUnit.GRAM))
    await click(app, button('Lưu thay đổi'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Không đổi được đơn vị cơ bản')).toBe(true)
    })
    expect(sent['update']).toEqual([
      expect.objectContaining({
        ingredientId: 'g-2',
        name: 'Siro đường',
        kind: IngredientKind.SEMI_FINISHED,
        baseUnit: BaseUnit.GRAM,
        expectedVersion: 1n,
      }),
    ])
  })

  it('sends every existing pack unit with the new one', async () => {
    const { app, sent } = await page(MANAGER)
    await click(app, byText(app.root, 'button', 'Đơn vị đóng gói của Đường'))
    const factor = await findBy(app, () => fieldByLabel(document.body, 'Quy đổi (g) 1') as HTMLInputElement)
    expect(factor.value).toBe('50000')
    await click(app, button('Thêm đơn vị đóng gói'))
    await click(app, button('Lưu đơn vị đóng gói'))
    expect(hasText(document.body, 'Vui lòng nhập trường này.')).toBe(true)
    expect(sent['packs']).toBeUndefined()
    await type(app, fieldByLabel(document.body, 'Tên 3'), 'Hộp')
    await type(app, fieldByLabel(document.body, 'Quy đổi (g) 3'), '1000,5')
    const reuse = allByText(document.body, 'label[nz-checkbox]', 'Đang dùng')[1]?.querySelector('input')
    if (!reuse) throw new Error('no checkbox for the second pack unit')
    await click(app, reuse)
    await click(app, button('Lưu đơn vị đóng gói'))
    await findBy(app, () => {
      expect(sent['packs']).toMatchObject([
        {
          ingredientId: 'g-1',
          expectedVersion: 3n,
          packUnits: [
            { id: 'p-1', name: 'Bao', factor: { milli: 50_000_000n }, active: true },
            { id: 'p-2', name: 'Gói', active: true },
            { id: '', name: 'Hộp', factor: { milli: 1_000_500n }, active: true },
          ],
        },
      ])
    })
  })

  it('locks the pack units while they are saved', async () => {
    const saved = gate()
    const { app, sent } = await page(MANAGER, {}, { hold: { packs: saved.promise } })
    await click(app, byText(app.root, 'button', 'Đơn vị đóng gói của Đường'))
    const name = await findBy(app, () => fieldByLabel(document.body, 'Tên 1') as HTMLInputElement)
    await click(app, button('Lưu đơn vị đóng gói'))
    const active = allByText(document.body, 'label[nz-checkbox]', 'Đang dùng')[0]
    if (!active) throw new Error('no checkbox for the first pack unit')
    await findBy(app, () => {
      expect(sent['packs']).toHaveLength(1)
      expect(name.matches(':disabled')).toBe(true)
      expect(button('Thêm đơn vị đóng gói').matches(':disabled')).toBe(true)
      expect(active.classList).toContain('ant-checkbox-wrapper-disabled')
    })
    await click(app, active)
    expect(active.querySelector('input')?.checked).toBe(true)
    saved.open()
    await findBy(app, () => {
      expect(document.querySelector('#pack-name-0')).toBeNull()
    })
  })

  it('reloads the list after a pack unit change refused as changed elsewhere, keeping the draft open', async () => {
    const { app, sent } = await page(MANAGER, { packs: new ConnectError('changed', Code.Aborted) })
    await click(app, byText(app.root, 'button', 'Đơn vị đóng gói của Đường'))
    const name = await findBy(app, () => fieldByLabel(document.body, 'Tên 1') as HTMLInputElement)
    await type(app, name, 'Bao lớn')
    await click(app, button('Lưu đơn vị đóng gói'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Đóng hộp thoại và mở lại sau khi danh sách tải lại để sửa từ bản mới.')).toBe(true)
      expect(sent['list']).toHaveLength(2)
    })
    // Still open on the draft, made from the version first shown; nothing is sent again by itself.
    expect((fieldByLabel(document.body, 'Tên 1') as HTMLInputElement).value).toBe('Bao lớn')
    expect(sent['packs']).toMatchObject([{ ingredientId: 'g-1', expectedVersion: 3n }])
  })

  it('lets a new pack unit be dropped before saving, and shows a refused change', async () => {
    const { app, sent } = await page(MANAGER, { packs: new ConnectError('pack unit names are distinct', Code.InvalidArgument) })
    await click(app, byText(app.root, 'button', 'Đơn vị đóng gói của Siro'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Chưa có đơn vị đóng gói nào.')).toBe(true)
    })
    await click(app, button('Thêm đơn vị đóng gói'))
    await click(app, button('Bỏ đơn vị đóng gói 1'))
    expect(hasText(document.body, 'Chưa có đơn vị đóng gói nào.')).toBe(true)
    await click(app, button('Lưu đơn vị đóng gói'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Tên đơn vị đóng gói bị trùng hoặc quy đổi không hợp lệ.')).toBe(true)
    })
    expect(sent['packs']).toEqual([expect.objectContaining({ ingredientId: 'g-2', packUnits: [] })])
  })

  it('names the recipes that block a deactivation', async () => {
    const { app, sent } = await page(MANAGER, { active: new ConnectError('in use', Code.FailedPrecondition) })
    await click(app, byText(app.root, 'button', 'Ngừng dùng Đường'))
    const dialog = await findBy(app, alertDialog)
    expect(hasText(dialog, 'Ngừng dùng Đường?')).toBe(true)
    await findBy(app, () => {
      expect([...alertDialog().querySelectorAll('li')].map((li) => li.textContent.trim())).toEqual(['Cà phê sữa M', 'Trân châu (Q1)'])
    })
    expect(dialog.querySelector('[role="alert"]')).toBeNull()
    await click(app, byText(dialog, 'button', 'Ngừng dùng'))
    await findBy(app, () => {
      expect(alertDialog().querySelector('[role="alert"]')?.textContent).toContain('Không ngừng dùng được.')
    })
    expect(sent['active']).toEqual([expect.objectContaining({ ingredientId: 'g-1', active: false, expectedVersion: 3n })])
  })

  it('reactivates an ingredient after confirmation', async () => {
    const { app, sent } = await page(MANAGER)
    await click(app, byText(app.root, 'button', 'Dùng lại Siro'))
    const dialog = await findBy(app, alertDialog)
    await click(app, byText(dialog, 'button', 'Dùng lại'))
    await findBy(app, () => {
      expect(sent['active']).toEqual([expect.objectContaining({ ingredientId: 'g-2', active: true, expectedVersion: 1n })])
      expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    })
  })
})

describe('pack unit check', () => {
  it('refuses a repeated name and a factor out of range', () => {
    const { errors, units } = checkPackUnits([
      { key: 0, id: 'p-1', name: 'Hộp', factor: '50', active: true },
      { key: 1, id: '', name: ' Hộp ', factor: '0', active: true },
      { key: 2, id: '', name: 'Thùng', factor: '1000001', active: true },
    ])
    expect(Object.keys(errors)).toEqual(['name-1', 'factor-1', 'factor-2'])
    expect(errors['name-1']).toBe('Tên đơn vị đóng gói bị trùng.')
    expect(units).toEqual([{ id: 'p-1', name: 'Hộp', factor: { milli: 50_000n }, active: true }])
  })
})
