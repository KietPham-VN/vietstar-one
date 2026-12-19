import type { MessageInitShape } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import { ScopeKind } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { InventoryService } from '@vietstar/api-client/operations/inventory'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { type RecipeSchema, RecipeService } from '@vietstar/api-client/operations/recipes'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  alertDialog,
  byText,
  click,
  currentUser,
  fieldByLabel,
  findBy,
  hasText,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
  renderApp,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)
beforeEach(() => {
  localStorage.clear()
})

type RecipeInit = MessageInitShape<typeof RecipeSchema>
const Q1 = { id: 'b-1', code: 'Q1', name: 'Quận 1', address: '1 Lê Lợi', timeZone: 'Asia/Ho_Chi_Minh', active: true, version: 1n }
const Q2 = { ...Q1, id: 'b-2', code: 'Q2', name: 'Quận 2' }
const LINE = { ingredientId: 'g-1', ingredientName: 'Cà phê hạt', baseUnit: BaseUnit.GRAM, quantity: { milli: 18_000n } }
const COMPANY: RecipeInit = { id: 'r-2', variantId: 'v-1', version: 2, lines: [LINE] }
const OWN: RecipeInit = { id: 'r-b2', variantId: 'v-1', branchId: 'b-1', version: 2, lines: [{ ...LINE, quantity: { milli: 20_000n } }] }
const WITHDRAWN: RecipeInit = { ...OWN, id: 'r-b1', version: 1, withdrawnAt: timestampFromDate(new Date(2026, 11, 18, 9, 0)) }

/** Branch manager of Q1: recipes managed there, read elsewhere in the menu. */
const AT_Q1 = [P.branchesRead, P.menuRead, P.recipesRead, P.recipesManage, P.ingredientsRead]

interface Options {
  scope?: ScopeKind
  codes?: string[]
  company?: RecipeInit[]
  branch?: { versions: RecipeInit[]; effective?: RecipeInit }
  withdrawFails?: ConnectError
}

async function branchRecipe(path: string, options: Options = {}) {
  const sent: Record<string, Record<string, unknown>[]> = { read: [], publish: [], withdraw: [] }
  const keep = (kind: string, request: object) => sent[kind]?.push(request as Record<string, unknown>)
  const company = options.company ?? [COMPANY]
  const codes = options.codes ?? AT_Q1
  const app = await renderApp(path, (router) => {
    router.service(AuthService, {
      getCurrentUser: () => {
        const scope =
          options.scope === ScopeKind.GLOBAL
            ? { kind: ScopeKind.GLOBAL }
            : { kind: ScopeKind.BRANCH, resourceType: 'branch', resourceId: 'b-1' }
        return { user: currentUser([]).user, csrfToken: 'csrf', permissions: codes.map((code) => ({ code, scope })) }
      },
    })
    router.service(BranchService, { listBranches: () => ({ branches: [Q1, Q2] }) })
    router.service(MenuService, {
      getMenu: () => ({ items: [{ id: 'i-1', name: 'Cà phê sữa', active: true, variants: [{ id: 'v-1', name: 'M' }] }] }),
    })
    router.service(InventoryService, {
      listIngredients: () => ({ ingredients: [{ id: 'g-1', name: 'Cà phê hạt', baseUnit: BaseUnit.GRAM, active: true }] }),
    })
    router.service(RecipeService, {
      getRecipeHistory: () => ({ versions: company, effective: company[0] }),
      getBranchRecipe: (request) => {
        keep('read', request)
        return options.branch ?? { versions: [OWN], effective: OWN }
      },
      publishBranchRecipe: (request) => {
        keep('publish', request)
        return { recipe: { ...OWN, version: 3 } }
      },
      withdrawBranchRecipe: (request) => {
        keep('withdraw', request)
        if (options.withdrawFails) throw options.withdrawFails
        return { recipe: OWN }
      },
    })
  })
  const panel = await findBy(app, () => {
    const found = app.root.querySelector<HTMLElement>('vs-recipe-branch-panel')
    if (!found) throw new Error('no branch panel')
    return found
  })
  return { app, panel, sent }
}

describe('RecipeBranchPanel', () => {
  it("shows the branch's own recipe and versions, and publishes the next one there only", async () => {
    const { app, panel, sent } = await branchRecipe('/operations/recipes/v-1')
    await findBy(app, () => {
      expect(hasText(panel, 'Đang áp dụng công thức riêng của chi nhánh, phiên bản 2.')).toBe(true)
    })
    expect(sent['read']).toMatchObject([{ branchId: 'b-1', subject: { subject: { case: 'variantId', value: 'v-1' } } }])
    expect(hasText(panel, 'Q1 · Quận 1')).toBe(true)
    expect(hasText(panel, 'Q2 · Quận 2')).toBe(false)
    // A branch grant manages the branch's recipe, not the company's.
    expect(hasText(app.root, 'Ban hành phiên bản mới')).toBe(false)
    await findBy(app, () => fieldByLabel(panel, 'Nguyên liệu 1'))
    await click(app, byText(panel, 'button', 'Ban hành phiên bản riêng 3'))
    await findBy(app, () => {
      expect(sent['publish']).toMatchObject([
        {
          branchId: 'b-1',
          subject: { subject: { case: 'variantId', value: 'v-1' } },
          lines: [{ ingredientId: 'g-1', quantity: { milli: 20_000n }, serviceModes: [] }],
        },
      ])
    })
  })

  it('withdraws the own version from its number after confirmation', async () => {
    const { app, panel, sent } = await branchRecipe('/operations/recipes/v-1')
    await click(app, await findBy(app, () => byText(panel, 'button', 'Rút công thức riêng')))
    const dialog = await findBy(app, alertDialog)
    expect(hasText(dialog, 'chi nhánh Q1 dùng công thức của công ty')).toBe(true)
    await click(app, byText(dialog, 'button', 'Rút công thức riêng'))
    await findBy(app, () => {
      expect(sent['withdraw']).toMatchObject([
        { branchId: 'b-1', subject: { subject: { case: 'variantId', value: 'v-1' } }, expectedVersion: 2 },
      ])
      expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    })
  })

  it('keeps the dialog open with the refusal when the version changed meanwhile', async () => {
    const { app, panel } = await branchRecipe('/operations/recipes/v-1', { withdrawFails: new ConnectError('changed', Code.Aborted) })
    await click(app, await findBy(app, () => byText(panel, 'button', 'Rút công thức riêng')))
    await click(app, byText(await findBy(app, alertDialog), 'button', 'Rút công thức riêng'))
    await findBy(app, () => {
      expect(hasText(alertDialog(), 'Dữ liệu vừa được người khác thay đổi.')).toBe(true)
    })
    await click(app, byText(alertDialog(), 'button', 'Hủy'))
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  })

  it('falls back to the company recipe after a withdrawal, with the withdrawn version kept', async () => {
    const { app, panel } = await branchRecipe('/operations/recipes/v-1', { branch: { versions: [WITHDRAWN], effective: COMPANY } })
    await findBy(app, () => {
      expect(hasText(panel, 'Đang áp dụng công thức của công ty, phiên bản 2.')).toBe(true)
    })
    expect(hasText(panel, 'Đã rút lúc')).toBe(true)
    expect(hasText(panel, 'Rút công thức riêng')).toBe(false)
  })

  it('needs the company recipe of a size before a branch differs from it', async () => {
    const { app, panel } = await branchRecipe('/operations/recipes/v-1', { company: [], branch: { versions: [] } })
    await findBy(app, () => {
      expect(hasText(panel, 'Chưa có công thức áp dụng tại chi nhánh này.')).toBe(true)
    })
    expect(hasText(panel, 'Ban hành công thức của công ty trước khi chi nhánh có công thức riêng.')).toBe(true)
    expect(panel.querySelector('vs-recipe-publish-form')).toBeNull()
  })

  it('reads another branch once chosen, without managing it for a reader', async () => {
    const { app, panel, sent } = await branchRecipe('/operations/recipes/v-1', {
      scope: ScopeKind.GLOBAL,
      codes: [P.branchesRead, P.menuRead, P.recipesRead],
    })
    const select = await findBy(app, () => fieldByLabel(panel, 'Chi nhánh') as HTMLSelectElement)
    select.value = 'Q2'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await findBy(app, () => {
      expect(sent['read']).toMatchObject([{ branchId: 'b-2' }])
      expect(hasText(panel, 'Đang áp dụng công thức riêng của chi nhánh, phiên bản 2.')).toBe(true)
    })
    expect(hasText(panel, 'Rút công thức riêng')).toBe(false)
    expect(panel.querySelector('vs-recipe-publish-form')).toBeNull()
  })
})
