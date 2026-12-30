import type { MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { InventoryService } from '@vietstar/api-client/operations/inventory'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { ServiceMode } from '@vietstar/api-client/operations/orders'
import { type RecipeSchema, RecipeService } from '@vietstar/api-client/operations/recipes'
import { BaseUnit, EnteredUnit } from '@vietstar/api-client/operations/values'
import { TestBed } from '@angular/core/testing'
import { Router } from '@angular/router'
import { SystemService } from '@vietstar/api-client/system'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  alertDialog,
  byText,
  click,
  currentUser,
  fieldByLabel,
  findBy,
  hasText,
  texts,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
  renderApp,
  type RenderedApp,
  type,
  gate,
  HELD_WAIT,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'
import { QueryClient } from '../../../core/query/query-client'
import { CurrentUser } from '../../../core/session/current-user'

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
  /** The publish answer, instead of version 3 without lines. */
  publishAnswer?: object
  /** The answer to the `call`-th history read (from 0), instead of `history`. */
  reads?: (call: number) => object | Promise<object>
}

/** The recipe page at `path`, its backend recording what was published. */
const V3: RecipeInit = { id: 'r-3', variantId: 'v-1', version: 3, lines: [{ ...BEANS, quantity: { milli: 25_000n } }] }

const submitButton = (app: RenderedApp) => app.root.querySelector<HTMLButtonElement>('button[type="submit"]')

/** Publishing waits for the version published: the status says so and the submit button is off. */
function expectLocked(app: RenderedApp): void {
  expect(hasText(app.root, 'Đang chờ tải phiên bản vừa ban hành')).toBe(true)
  expect(submitButton(app)?.disabled).toBe(true)
}

/** The wait is over: the draft, which is the version read, can be changed and then published. */
async function expectUnlocked(app: RenderedApp): Promise<void> {
  await findBy(app, () => {
    expect(hasText(app.root, 'Đang chờ tải phiên bản vừa ban hành')).toBe(false)
    expect(fieldByLabel(app.root, 'Định lượng 1').matches(':disabled')).toBe(false)
  })
  await change(app, '99')
  expect(submitButton(app)?.disabled).toBe(false)
}

/** Changes the first quantity, so that there is something to publish. */
const change = (app: RenderedApp, quantity = '19') => type(app, fieldByLabel(app.root, 'Định lượng 1'), quantity)

/** Presses the button `name` of the form and the one of the same name that confirms it. */
async function publish(app: RenderedApp, name: string): Promise<void> {
  await click(app, byText(app.root, 'button', name))
  await click(app, byText(await findBy(app, alertDialog), 'button', name))
}

/** As `publish`, while a held answer keeps the application from settling. */
async function publishHeldOpen(app: RenderedApp, name: string): Promise<void> {
  await click(app, byText(app.root, 'button', name))
  byText(await findBy(app, alertDialog), 'button', name).click()
}

async function editor(path: string, options: Options = {}) {
  const published: { method: string; request: Record<string, unknown> }[] = []
  const reads: Record<string, unknown>[] = []
  const publish = (method: string) => async (request: object) => {
    published.push({ method, request: request as Record<string, unknown> })
    await options.publishHeld
    if (options.publishFails) throw options.publishFails
    return options.publishAnswer ?? { recipe: { id: 'r-3', version: 3 } }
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
      getRecipeHistory: (request) => {
        // As the server: an id that is not a UUID is refused (only the menu's ids stand for them here).
        if (!['v-1', 'm-1'].includes(request.subject?.subject.value ?? '')) throw new ConnectError('not a UUID', Code.InvalidArgument)
        reads.push({ ...request })
        if (options.reads) return options.reads(reads.length - 1)
        return options.history ?? { versions: [V2, V1], effective: V2 }
      },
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
  return { app, published, reads }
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
    await change(app)
    await publish(app, 'Ban hành phiên bản 3')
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
    await publish(app, 'Ban hành phiên bản 3')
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

  it.each([
    ['size', '/operations/recipes/v-1'],
    ['modifier', '/operations/recipes/modifiers/m-1'],
  ])('publishes nothing for a %s while the lines are those in force', async (_, path) => {
    const { app, published } = await editor(path)
    await findBy(app, () => fieldByLabel(app.root, 'Nguyên liệu 2'))
    const nothingNew = () => [submitButton(app)?.disabled, hasText(app.root, 'Chưa có thay đổi so với công thức đang áp dụng.')]
    expect(nothingNew()).toEqual([true, true])
    // Enter in a field submits the form without its button.
    app.root.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }))
    await app.stable()
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()

    await change(app)
    expect(nothingNew()).toEqual([false, false])
    // The same 18 g again, in kilograms.
    await change(app, '0,018')
    await pick(app, 'Đơn vị 1', String(EnteredUnit.KILOGRAM))
    expect(nothingNew()).toEqual([true, true])
    // A mistake is no change either, but submitting it says what is wrong.
    await change(app, '')
    expect(nothingNew()).toEqual([false, false])
    expect(published).toEqual([])
  })

  it('shows what changes before it publishes, and sends nothing when that is cancelled', async () => {
    const { app, published } = await editor('/operations/recipes/v-1')
    await findBy(app, () => fieldByLabel(app.root, 'Nguyên liệu 2'))
    await change(app, '180')
    await click(app, byText(app.root, 'button', 'Bỏ dòng 2'))
    await click(app, byText(app.root, 'button', 'Ban hành phiên bản 3'))
    const dialog = alertDialog()
    expect(hasText(dialog, 'Ban hành phiên bản 3?')).toBe(true)
    expect(hasText(dialog, 'So với công thức đang áp dụng')).toBe(true)
    expect(texts(dialog, 'li')).toEqual(['ĐổiCà phê hạt: 18 g → 180 g', 'BỏLy giấy: 1 cái · Mang đi, Giao hàng'])
    await click(app, byText(dialog, 'button', 'Hủy'))
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect(published).toEqual([])
    // The draft is kept.
    expect((fieldByLabel(app.root, 'Định lượng 1') as HTMLInputElement).value).toBe('180')
  })

  it('publishes once when the answer was lost and the confirmation is pressed again', async () => {
    const failures = { publishFails: new ConnectError('down', Code.Unavailable) }
    const { app, published } = await editor('/operations/recipes/v-1', failures)
    await findBy(app, () => fieldByLabel(app.root, 'Nguyên liệu 2'))
    await change(app)
    await publish(app, 'Ban hành phiên bản 3')
    await findBy(app, () => {
      expect(alertDialog().querySelector('vs-error-alert')).not.toBeNull()
    })
    await click(app, byText(alertDialog(), 'button', 'Ban hành phiên bản 3'))
    await findBy(app, () => {
      expect(published).toHaveLength(2)
    })
    expect(published[1]?.request['idempotencyKey']).toBe(published[0]?.request['idempotencyKey'])
  })

  it('drops the confirmation when a version published elsewhere takes the place of the one compared with', async () => {
    const { app, published } = await editor('/operations/recipes/v-1', {
      reads: (call) => (call === 0 ? { versions: [V2, V1], effective: V2 } : { versions: [V3, V2, V1], effective: V3 }),
    })
    await findBy(app, () => fieldByLabel(app.root, 'Nguyên liệu 2'))
    await change(app)
    await click(app, byText(app.root, 'button', 'Ban hành phiên bản 3'))
    alertDialog()
    TestBed.inject(QueryClient).invalidate(RecipeService)
    await findBy(app, () => {
      expect(document.querySelector('[role="alertdialog"]')).toBeNull()
      expect(hasText(app.root, 'Phiên bản hiện hành 3')).toBe(true)
    })
    expect(published).toEqual([])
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
    await publish(app, 'Ban hành phiên bản 3')
    // The confirmation stays open with the reason; closed, the form keeps it beside the lines to correct.
    await findBy(app, () => {
      expect(hasText(alertDialog(), 'hình thức phục vụ bị trùng')).toBe(true)
    })
    expect(hasText(app.root, 'hình thức phục vụ bị trùng')).toBe(false)
    await click(app, byText(alertDialog(), 'button', 'Hủy'))
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect(hasText(app.root, 'hình thức phục vụ bị trùng')).toBe(true)
    expect(published[0]?.request).toMatchObject({ lines: [{ ingredientId: 'g-1', serviceModes: [ServiceMode.DINE_IN] }] })
  })

  it('says a modifier without a recipe consumes nothing, and publishes its first version', async () => {
    const { app, published } = await editor('/operations/recipes/modifiers/m-1', { history: { versions: [] } })
    await findBy(app, () => {
      expect(hasText(app.root, 'Công thức tùy chọn: Topping · Trân châu')).toBe(true)
      expect(hasText(app.root, 'Chưa có công thức công ty. Tùy chọn vẫn bán được')).toBe(true)
    })
    expect(hasText(app.root, 'Lịch sử phiên bản')).toBe(false)
    await findBy(app, () => fieldByLabel(app.root, 'Nguyên liệu 1'))
    await pick(app, 'Nguyên liệu 1', 'g-1')
    await pick(app, 'Đơn vị 1', String(EnteredUnit.KILOGRAM))
    await type(app, fieldByLabel(app.root, 'Định lượng 1'), '0,03')
    await click(app, byText(app.root, 'button', 'Ban hành phiên bản 1'))
    // The first version shows what it is made of: 0,03 kg is 30 g.
    expect(texts(alertDialog(), 'li')).toEqual(['ThêmCà phê hạt: 30 g'])
    expect(published).toEqual([])
    await click(app, byText(alertDialog(), 'button', 'Ban hành phiên bản 1'))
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

  it('stays on the size when its address carries a modifierId query parameter', async () => {
    const { app, reads } = await editor('/operations/recipes/v-1?modifierId=m-1', { codes: READER })
    await findBy(app, () => {
      expect(hasText(app.root, 'Công thức: Cà phê sữa · M')).toBe(true)
    })
    expect(hasText(app.root, 'Công thức tùy chọn')).toBe(false)
    expect(reads).toMatchObject([{ subject: { subject: { case: 'variantId', value: 'v-1' } } }])
  })

  it('starts the next draft from the published version, and its reload keeps a draft being written', async () => {
    const reload = gate()
    const { app, published } = await editor('/operations/recipes/v-1', {
      publishAnswer: { recipe: V3 },
      reads: async (call) => {
        if (call === 0) return { versions: [V2, V1], effective: V2 }
        await reload.promise
        return { versions: [V3, V2, V1], effective: V3 }
      },
    })
    await findBy(app, () => fieldByLabel(app.root, 'Nguyên liệu 2'))
    await click(app, byText(app.root, 'button', 'Bỏ dòng 2'))
    await type(app, fieldByLabel(app.root, 'Định lượng 1'), '25')
    // The held reload keeps the application busy: wait for the screen without waiting for it to settle.
    await publishHeldOpen(app, 'Ban hành phiên bản 3')
    const quantity = await vi.waitFor(() => {
      expect(published).toHaveLength(1)
      expect(hasText(document.body, 'Đã ban hành phiên bản 3.')).toBe(true)
      // The draft now starts from version 3 (one line of 25 g), before the history has reloaded.
      expect(app.root.querySelector('#line-quantity-1')).toBeNull()
      const field = app.root.querySelector<HTMLInputElement>('#line-quantity-0')
      if (!field) throw new Error('no draft')
      expect(field.value).toBe('25')
      return field
    }, HELD_WAIT)
    quantity.value = '30'
    quantity.dispatchEvent(new Event('input', { bubbles: true }))
    reload.open()
    await findBy(app, () => {
      expect(hasText(app.root, 'Phiên bản hiện hành 3')).toBe(true)
    })
    expect(app.root.querySelector<HTMLInputElement>('#line-quantity-0')?.value).toBe('30')
  })

  it('keeps editing and publishing locked, when the answer names no version, with a retry while reads show the version before', async () => {
    // The read right after publishing still shows version 2; the one asked for again shows version 3.
    const { app, reads } = await editor('/operations/recipes/v-1', {
      publishAnswer: {},
      reads: (call) => (call < 2 ? { versions: [V2, V1], effective: V2 } : { versions: [V3, V2, V1], effective: V3 }),
    })
    await findBy(app, () => fieldByLabel(app.root, 'Nguyên liệu 2'))
    await change(app)
    await publish(app, 'Ban hành phiên bản 3')
    await findBy(app, () => {
      expect(reads).toHaveLength(2)
      expectLocked(app)
      expect(fieldByLabel(app.root, 'Định lượng 1').matches(':disabled')).toBe(true)
    })
    await click(app, byText(app.root, 'button', 'Tải lại'))
    await expectUnlocked(app)
    expect(reads).toHaveLength(3)
    expect((byText(app.root, 'button', 'Ban hành phiên bản 4') as HTMLButtonElement).disabled).toBe(false)
    expect(app.root.querySelector<HTMLInputElement>('#line-quantity-1')).toBeNull()
  })

  it('takes a read without a recipe in force as no confirmation, when the answer names no version', async () => {
    const { app, reads } = await editor('/operations/recipes/v-1', {
      publishAnswer: {},
      reads: (call) => [{ versions: [V2, V1], effective: V2 }, { versions: [V2, V1] }][call] ?? { versions: [V3, V2, V1], effective: V3 },
    })
    await findBy(app, () => fieldByLabel(app.root, 'Nguyên liệu 2'))
    await change(app)
    await publish(app, 'Ban hành phiên bản 3')
    await findBy(app, () => {
      expect(reads).toHaveLength(2)
      expect(hasText(app.root, 'Chưa có công thức')).toBe(true)
      expectLocked(app)
    })
    await click(app, byText(app.root, 'button', 'Tải lại'))
    await expectUnlocked(app)
    expect(byText(app.root, 'button', 'Ban hành phiên bản 4')).toBeTruthy()
  })

  it('keeps waiting for the published version when a failed read removes the form and the retry shows the version before', async () => {
    const { app, reads } = await editor('/operations/recipes/v-1', {
      publishAnswer: { recipe: V3 },
      reads: (call) => {
        if (call === 1) throw new ConnectError('down', Code.Internal)
        return call < 3 ? { versions: [V2, V1], effective: V2 } : { versions: [V3, V2, V1], effective: V3 }
      },
    })
    await findBy(app, () => fieldByLabel(app.root, 'Nguyên liệu 2'))
    await change(app)
    await publish(app, 'Ban hành phiên bản 3')
    await click(app, await findBy(app, () => byText(app.root, 'button', 'Thử lại')))
    await findBy(app, () => {
      expect(reads).toHaveLength(3)
      // Back with the version before: still waiting, the draft from the version published.
      expectLocked(app)
      expect(app.root.querySelector('#line-quantity-1')).toBeNull()
    })
    await click(app, byText(app.root, 'button', 'Tải lại'))
    await expectUnlocked(app)
    expect(reads).toHaveLength(4)
  })

  it('keeps the draft written after publishing when a failed read removes the form', async () => {
    const reload = gate()
    const { app, reads } = await editor('/operations/recipes/v-1', {
      publishAnswer: { recipe: V3 },
      reads: async (call) => {
        if (call === 1) {
          await reload.promise
          throw new ConnectError('down', Code.Internal)
        }
        return call === 0 ? { versions: [V2, V1], effective: V2 } : { versions: [V3, V2, V1], effective: V3 }
      },
    })
    await findBy(app, () => fieldByLabel(app.root, 'Nguyên liệu 2'))
    // The held read keeps the application busy: wait for the screen without waiting for it to settle.
    await change(app)
    await publishHeldOpen(app, 'Ban hành phiên bản 3')
    const quantity = () => fieldByLabel(app.root, 'Định lượng 1') as HTMLInputElement
    await vi.waitFor(() => {
      expect(reads).toHaveLength(2)
      expect(app.root.querySelector('#line-quantity-1')).toBeNull()
    }, HELD_WAIT)
    quantity().value = '27'
    quantity().dispatchEvent(new Event('input', { bubbles: true }))
    reload.open()
    await click(app, await findBy(app, () => byText(app.root, 'button', 'Thử lại')))
    await findBy(app, () => {
      expect(reads).toHaveLength(3)
      expect(quantity().value).toBe('27')
    })
  })

  it('sends no other version from a form that comes back while the publish is being sent', async () => {
    const held: { release?: () => void } = {}
    const publishHeld = new Promise<void>((resolve) => {
      held.release = resolve
    })
    const { app, published, reads } = await editor('/operations/recipes/v-1', {
      publishHeld,
      reads: (call) => {
        if (call === 1) throw new ConnectError('down', Code.Internal)
        return { versions: [V2, V1], effective: V2 }
      },
    })
    await findBy(app, () => fieldByLabel(app.root, 'Nguyên liệu 2'))
    await change(app)
    await publish(app, 'Ban hành phiên bản 3')
    await findBy(app, () => {
      expect(published).toHaveLength(1)
    })
    TestBed.inject(QueryClient).invalidate(RecipeService)
    await click(app, await findBy(app, () => byText(app.root, 'button', 'Thử lại')))
    const submit = await findBy(app, () => {
      expect(reads).toHaveLength(3)
      return byText(app.root, 'button', 'Ban hành phiên bản 3')
    })
    await click(app, submit)
    expect(published).toHaveLength(1)
    held.release?.()
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã ban hành phiên bản 3.')).toBe(true)
    })
  })

  it('drops the answer of a publish sent before the session ended', async () => {
    const held: { release?: () => void } = {}
    const publishHeld = new Promise<void>((resolve) => {
      held.release = resolve
    })
    const { app, published } = await editor('/operations/recipes/v-1', { publishHeld, publishAnswer: { recipe: V3 } })
    await findBy(app, () => fieldByLabel(app.root, 'Nguyên liệu 2'))
    await change(app)
    await publish(app, 'Ban hành phiên bản 3')
    await findBy(app, () => {
      expect(published).toHaveLength(1)
    })
    // The session ends (the application leaves the page), then the answer arrives; the next session opens the page again.
    TestBed.inject(QueryClient).clear()
    await app.stable()
    held.release?.()
    await publishHeld
    await app.stable()
    await TestBed.inject(CurrentUser).load()
    await TestBed.inject(Router).navigateByUrl('/operations/recipes/v-1')
    await findBy(app, () => {
      expect(fieldByLabel(app.root, 'Nguyên liệu 2')).toBeTruthy()
    })
    await expectUnlocked(app)
    expect(hasText(document.body, 'Đã ban hành phiên bản 3.')).toBe(false)
  })

  it.each([
    ['/operations/recipes/v-9', 'Không tìm thấy cỡ món'],
    ['/operations/recipes/modifiers/m-9', 'Không tìm thấy tùy chọn'],
  ])('says when %s is not on the menu', async (path, message) => {
    const { app, reads } = await editor(path, { codes: READER })
    await findBy(app, () => {
      expect(hasText(app.root, message)).toBe(true)
    })
    // The history is not asked for a subject the menu does not have.
    expect(reads).toHaveLength(0)
  })
})
