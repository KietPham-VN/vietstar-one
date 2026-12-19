import type { MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { InventoryService } from '@vietstar/api-client/operations/inventory'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { ServiceMode } from '@vietstar/api-client/operations/orders'
import { type RecipeSchema, RecipeService } from '@vietstar/api-client/operations/recipes'
import { BaseUnit, EnteredUnit } from '@vietstar/api-client/operations/values'
import { SystemService } from '@vietstar/api-client/system'
import { beforeAll, describe, expect, it } from 'vitest'
import {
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
  type,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

type RecipeInit = MessageInitShape<typeof RecipeSchema>
const BEANS = { ingredientId: 'g-1', ingredientName: 'Cà phê hạt', baseUnit: BaseUnit.GRAM }
const CUP = { ingredientId: 'g-2', ingredientName: 'Ly giấy', baseUnit: BaseUnit.PIECE }
const V2: RecipeInit = {
  id: 'r-2',
  variantId: 'v-1',
  version: 2,
  lines: [
    { ...BEANS, quantity: { milli: 18_000n } },
    { ...CUP, quantity: { milli: 1_000n }, serviceModes: [ServiceMode.TAKEAWAY, ServiceMode.DELIVERY] },
  ],
}
const V1: RecipeInit = { id: 'r-1', variantId: 'v-1', version: 1, lines: [{ ...BEANS, quantity: { milli: 20_000n } }] }

const READER = [P.recipesRead, P.menuRead]
const PUBLISHER = [P.recipesRead, P.recipesManage, P.ingredientsRead, P.menuRead]

interface Options {
  codes?: string[]
  history?: { versions: RecipeInit[]; effective?: RecipeInit }
  listIngredients?: () => object
  publishFails?: ConnectError
  /** Holds the publish answer until it settles. */
  publishHeld?: Promise<void>
}

/** The recipe page at `path`, its backend recording what was published. */
async function editor(path: string, options: Options = {}) {
  const published: { method: string; request: Record<string, unknown> }[] = []
  const publish = (method: string) => async (request: object) => {
    published.push({ method, request: request as Record<string, unknown> })
    await options.publishHeld
    if (options.publishFails) throw options.publishFails
    return { recipe: { id: 'r-3', version: 3 } }
  }
  const app = await renderApp(path, (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser(options.codes ?? PUBLISHER) })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    router.service(MenuService, {
      getMenu: () => ({
        items: [{ id: 'i-1', name: 'Cà phê sữa', active: true, variants: [{ id: 'v-1', name: 'M' }] }],
        modifierGroups: [{ id: 'mg-1', name: 'Topping', active: true, modifiers: [{ id: 'm-1', name: 'Trân châu', active: true }] }],
      }),
    })
    router.service(RecipeService, {
      getRecipeHistory: () => options.history ?? { versions: [V2, V1], effective: V2 },
      publishRecipe: publish('variant'),
      publishModifierRecipe: publish('modifier'),
    })
    router.service(InventoryService, {
      listIngredients:
        options.listIngredients ??
        (() => ({
          ingredients: [
            { id: 'g-1', name: 'Cà phê hạt', baseUnit: BaseUnit.GRAM, active: true },
            { id: 'g-2', name: 'Ly giấy', baseUnit: BaseUnit.PIECE, active: true },
          ],
        })),
    })
  })
  return { app, published }
}

/** The service-mode checkbox `mode` of line `line` (1-based). */
function modeBox(line: number, mode: string): HTMLInputElement {
  const group = byText(document.body, '[role="group"]', `Dòng ${line}`)
  const input = byText(group, 'label[nz-checkbox]', mode).querySelector<HTMLInputElement>('input')
  if (!input) throw new Error(`no ${mode} checkbox on line ${line}`)
  return input
}

async function pick(app: RenderedApp, label: string, value: string): Promise<void> {
  const select = fieldByLabel(app.root, label) as HTMLSelectElement
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
  await app.stable()
}

describe('RecipeEditorPage', () => {
  it('locks the service modes while a version is published', async () => {
    const held: { release?: () => void } = {}
    const publishHeld = new Promise<void>((resolve) => {
      held.release = resolve
    })
    const release = () => held.release?.()
    const { app, published } = await editor('/operations/recipes/v-1', { publishHeld })
    await findBy(app, () => fieldByLabel(app.root, 'Nguyên liệu 2'))
    expect(modeBox(1, 'Tại chỗ').disabled).toBe(false)
    await click(app, byText(app.root, 'button', 'Ban hành phiên bản 3'))
    await findBy(app, () => {
      expect(published).toHaveLength(1)
      expect(modeBox(1, 'Tại chỗ').disabled).toBe(true)
    })
    release()
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã ban hành phiên bản 3.')).toBe(true)
    })
  })

  it('shows the current version with its service modes and every earlier version, read-only for a reader', async () => {
    const { app } = await editor('/operations/recipes/v-1', { codes: READER })
    await findBy(app, () => {
      expect(hasText(app.root, 'Phiên bản hiện hành 2')).toBe(true)
    })
    expect(hasText(app.root, 'Công thức: Cà phê sữa · M')).toBe(true)
    expect(hasText(app.root, 'Mang đi, Giao hàng')).toBe(true)
    expect(hasText(app.root, 'Mọi hình thức')).toBe(true)
    const history = byText(app.root, 'ol', 'Phiên bản của công ty')
    expect([...history.querySelectorAll('summary')].map((s) => s.textContent.replace(/\s+/g, ' ').trim())).toEqual([
      expect.stringMatching(/^Phiên bản 2Ban hành lúc.*Đang áp dụng$/),
      expect.stringMatching(/^Phiên bản 1Ban hành lúc/),
    ])
    expect(hasText(app.root, 'Ban hành phiên bản mới')).toBe(false)
    expect(app.root.querySelector('vs-recipe-branch-panel')).toBeNull()
  })

  it('keeps the current version readable when the ingredient list fails, with the error in the publishing form', async () => {
    const { app } = await editor('/operations/recipes/v-1', {
      listIngredients: () => {
        throw new ConnectError('down', Code.Unavailable)
      },
    })
    await findBy(app, () => {
      expect(hasText(app.root, 'Phiên bản hiện hành 2')).toBe(true)
      expect(hasText(app.root, 'Ban hành phiên bản mới')).toBe(true)
      expect(app.root.querySelector('vs-error-state')).not.toBeNull()
    })
    expect(app.root.querySelector('#line-ingredient-0')).toBeNull()
  })

  it('publishes lines per service mode, refusing one ingredient twice for the same mode', async () => {
    const { app, published } = await editor('/operations/recipes/v-1')
    await findBy(app, () => fieldByLabel(app.root, 'Nguyên liệu 2'))
    await click(app, byText(app.root, 'button', 'Thêm nguyên liệu'))
    await pick(app, 'Nguyên liệu 3', 'g-1')
    await type(app, fieldByLabel(app.root, 'Định lượng 3'), '20')
    await click(app, modeBox(3, 'Mang đi'))
    await click(app, modeBox(3, 'Giao hàng'))
    await click(app, byText(app.root, 'button', 'Ban hành phiên bản 3'))
    expect(hasText(app.root, 'Nguyên liệu này đã có ở dòng trên cho cùng hình thức phục vụ.')).toBe(true)
    expect(published).toEqual([])

    await click(app, modeBox(1, 'Tại chỗ'))
    await click(app, byText(app.root, 'button', 'Ban hành phiên bản 3'))
    await findBy(app, () => {
      expect(published).toHaveLength(1)
    })
    expect(published[0]?.method).toBe('variant')
    expect(published[0]?.request).toMatchObject({
      variantId: 'v-1',
      lines: [
        {
          ingredientId: 'g-1',
          quantity: { milli: 18_000n },
          unit: EnteredUnit.GRAM,
          serviceModes: [ServiceMode.TAKEAWAY, ServiceMode.DELIVERY],
        },
        {
          ingredientId: 'g-2',
          quantity: { milli: 1_000n },
          unit: EnteredUnit.PIECE,
          serviceModes: [ServiceMode.TAKEAWAY, ServiceMode.DELIVERY],
        },
        { ingredientId: 'g-1', quantity: { milli: 20_000n }, unit: EnteredUnit.GRAM, serviceModes: [ServiceMode.DINE_IN] },
      ],
    })
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã ban hành phiên bản 3.')).toBe(true)
    })
  })

  it('asks for a mode on every line and shows a refused version', async () => {
    const { app, published } = await editor('/operations/recipes/v-1', {
      publishFails: new ConnectError('overlapping service modes', Code.InvalidArgument),
    })
    await findBy(app, () => fieldByLabel(app.root, 'Nguyên liệu 2'))
    for (const mode of ['Tại chỗ', 'Mang đi', 'Giao hàng']) await click(app, modeBox(1, mode))
    await click(app, byText(app.root, 'button', 'Ban hành phiên bản 3'))
    expect(hasText(app.root, 'Chọn ít nhất một hình thức phục vụ.')).toBe(true)
    await click(app, modeBox(1, 'Tại chỗ'))
    await click(app, byText(app.root, 'button', 'Bỏ dòng 2'))
    await click(app, byText(app.root, 'button', 'Ban hành phiên bản 3'))
    await findBy(app, () => {
      expect(hasText(app.root, 'hình thức phục vụ bị trùng')).toBe(true)
    })
    expect(published[0]?.request).toMatchObject({ lines: [{ ingredientId: 'g-1', serviceModes: [ServiceMode.DINE_IN] }] })
  })

  it('says a modifier without a recipe consumes nothing, and publishes its first version', async () => {
    const { app, published } = await editor('/operations/recipes/modifiers/m-1', { history: { versions: [] } })
    await findBy(app, () => {
      expect(hasText(app.root, 'Công thức tùy chọn: Topping · Trân châu')).toBe(true)
      expect(hasText(app.root, 'Tùy chọn chưa có công thức vẫn bán được và không trừ nguyên liệu nào khi pha.')).toBe(true)
    })
    expect(hasText(app.root, 'Lịch sử phiên bản')).toBe(false)
    await findBy(app, () => fieldByLabel(app.root, 'Nguyên liệu 1'))
    await pick(app, 'Nguyên liệu 1', 'g-1')
    await pick(app, 'Đơn vị 1', String(EnteredUnit.KILOGRAM))
    await type(app, fieldByLabel(app.root, 'Định lượng 1'), '0,03')
    await click(app, byText(app.root, 'button', 'Ban hành phiên bản 1'))
    await findBy(app, () => {
      expect(published).toMatchObject([
        {
          method: 'modifier',
          request: {
            modifierId: 'm-1',
            lines: [{ ingredientId: 'g-1', quantity: { milli: 30n }, unit: EnteredUnit.KILOGRAM, serviceModes: [] }],
          },
        },
      ])
    })
  })

  it('asks for ingredients first when there is none to use', async () => {
    const { app } = await editor('/operations/recipes/v-1', { listIngredients: () => ({ ingredients: [] }) })
    await findBy(app, () => {
      expect(hasText(app.root, 'Thêm nguyên liệu tại trang Nguyên liệu trước.')).toBe(true)
    })
  })

  it.each([
    ['/operations/recipes/v-9', 'Không tìm thấy cỡ món'],
    ['/operations/recipes/modifiers/m-9', 'Không tìm thấy tùy chọn'],
  ])('says when %s is not on the menu', async (path, message) => {
    const { app } = await editor(path, { codes: READER })
    await findBy(app, () => {
      expect(hasText(app.root, message)).toBe(true)
    })
  })
})
