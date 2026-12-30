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
import { TestBed } from '@angular/core/testing'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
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
  type RenderedApp,
  type,
  gate,
  HELD_WAIT,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'
import { QueryClient } from '../../../core/query/query-client'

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
  /** The answer to the `call`-th read (from 0) of the branch recipe at `branchId`, instead of `branch`. */
  reads?: (branchId: string, call: number) => object | Promise<object>
  withdrawFails?: ConnectError
  /** The failure of the `call`-th withdrawal (from 0), if any, instead of `withdrawFails`. */
  withdrawFailures?: (call: number) => ConnectError | undefined
  /** The publish answer, instead of version 3 of the own recipe. */
  publishAnswer?: object
}

/** Changes the first quantity of the branch's draft, then publishes it through the confirmation. */
async function publishChanged(app: RenderedApp, panel: HTMLElement, name: string): Promise<void> {
  await type(app, await findBy(app, () => fieldByLabel(panel, 'Định lượng 1')), '21')
  await click(app, byText(panel, 'button', name))
  byText(await findBy(app, alertDialog), 'button', name).click()
}

/** The wait for the version published is over: the draft can be changed and published under `name`. */
async function expectPublishable(app: RenderedApp, panel: HTMLElement, name: string): Promise<void> {
  await findBy(app, () => {
    expect(hasText(panel, 'Đang chờ tải phiên bản vừa ban hành')).toBe(false)
    byText(panel, 'button', name)
  })
  await type(app, fieldByLabel(panel, 'Định lượng 1'), '99')
  expect((byText(panel, 'button', name) as HTMLButtonElement).disabled).toBe(false)
}

/** The confirm button of the open withdrawal dialog. */
const confirmButton = () => byText(alertDialog(), 'button', 'Rút công thức riêng')

async function branchRecipe(path: string, options: Options = {}) {
  const sent: Record<string, Record<string, unknown>[]> = { read: [], publish: [], withdraw: [], history: [] }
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
      getMenu: () => ({
        items: [{ id: 'i-1', name: 'Cà phê sữa', active: true, variants: [{ id: 'v-1', name: 'M' }] }],
        modifierGroups: [{ id: 'mg-1', name: 'Topping', active: true, modifiers: [{ id: 'm-1', name: 'Trân châu', active: true }] }],
      }),
    })
    router.service(InventoryService, {
      listIngredients: () => ({ ingredients: [{ id: 'g-1', name: 'Cà phê hạt', baseUnit: BaseUnit.GRAM, active: true }] }),
    })
    router.service(RecipeService, {
      getRecipeHistory: (request) => {
        keep('history', request)
        return { versions: company, effective: company[0] }
      },
      getBranchRecipe: (request) => {
        keep('read', request)
        if (options.reads) return options.reads(request.branchId, (sent['read']?.length ?? 1) - 1)
        return options.branch ?? { versions: [OWN], effective: OWN }
      },
      publishBranchRecipe: (request) => {
        keep('publish', request)
        return options.publishAnswer ?? { recipe: { ...OWN, version: 3 } }
      },
      withdrawBranchRecipe: (request) => {
        keep('withdraw', request)
        const failure = options.withdrawFailures?.((sent['withdraw']?.length ?? 1) - 1) ?? options.withdrawFails
        if (failure) throw failure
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
    await publishChanged(app, panel, 'Ban hành phiên bản riêng 3')
    await findBy(app, () => {
      expect(sent['publish']).toMatchObject([
        {
          branchId: 'b-1',
          subject: { subject: { case: 'variantId', value: 'v-1' } },
          lines: [{ ingredientId: 'g-1', quantity: { milli: 21_000n }, serviceModes: [] }],
        },
      ])
    })
  })

  const KEEP = 'Giống công thức công ty. Ban hành để chi nhánh giữ nguyên công thức này khi công ty đổi.'

  it.each([
    ['never had a recipe of its own', [], 'Ban hành phiên bản riêng 1'],
    ['withdrew its own', [WITHDRAWN], 'Ban hành phiên bản riêng 2'],
  ])('lets a branch that %s keep the company recipe as it is now', async (_, versions, name) => {
    const { app, panel, sent } = await branchRecipe('/operations/recipes/v-1', { branch: { versions, effective: COMPANY } })
    const button = (await findBy(app, () => byText(panel, 'button', name))) as HTMLButtonElement
    expect(button.disabled).toBe(false)
    const reason = document.getElementById(button.getAttribute('aria-describedby') ?? '')
    expect(reason?.textContent.trim()).toBe(KEEP)
    await click(app, button)
    const dialog = await findBy(app, alertDialog)
    expect(hasText(dialog, KEEP)).toBe(true)
    expect(dialog.querySelector('li')).toBeNull()
    expect(sent['publish']).toEqual([])
    await click(app, byText(dialog, 'button', name))
    await findBy(app, () => {
      expect(sent['publish']).toMatchObject([{ branchId: 'b-1', lines: [{ ingredientId: 'g-1', quantity: { milli: 18_000n } }] }])
    })
  })

  it('lists the changes, and no longer says the recipe is kept, once the branch draft differs from the company recipe', async () => {
    const { app, panel } = await branchRecipe('/operations/recipes/v-1', { branch: { versions: [], effective: COMPANY } })
    await type(app, await findBy(app, () => fieldByLabel(panel, 'Định lượng 1')), '21')
    expect(hasText(panel, KEEP)).toBe(false)
    await click(app, byText(panel, 'button', 'Ban hành phiên bản riêng 1'))
    const dialog = await findBy(app, alertDialog)
    expect(hasText(dialog, KEEP)).toBe(false)
    expect(hasText(dialog, '18 g → 21 g')).toBe(true)
  })

  it('publishes no copy of the recipe a branch already has of its own', async () => {
    const { app, panel } = await branchRecipe('/operations/recipes/v-1')
    const button = await findBy(app, () => byText(panel, 'button', 'Ban hành phiên bản riêng 3'))
    expect((button as HTMLButtonElement).disabled).toBe(true)
    expect(hasText(panel, 'Chưa có thay đổi so với công thức đang áp dụng.')).toBe(true)
    expect(hasText(panel, KEEP)).toBe(false)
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
      // Only what was done: the reloaded panel says what applies now.
      expect(hasText(document.body, 'Đã rút công thức riêng của chi nhánh.')).toBe(true)
    })
  })

  it('reads the branch recipe again after a refused withdrawal, and waits for it before another attempt', async () => {
    const reread = gate()
    const { app, panel, sent } = await branchRecipe('/operations/recipes/v-1', {
      reads: async (_, call) => {
        if (call > 0) await reread.promise
        return { versions: [OWN], effective: OWN }
      },
      withdrawFailures: (call) => (call === 0 ? new ConnectError('changed', Code.Aborted) : undefined),
    })
    await click(app, await findBy(app, () => byText(panel, 'button', 'Rút công thức riêng')))
    await findBy(app, alertDialog)
    // The held read keeps the application busy: wait for the screen without waiting for it to settle.
    confirmButton().click()
    await vi.waitFor(() => {
      expect(hasText(alertDialog(), 'Công thức riêng vừa được thay đổi ở nơi khác.')).toBe(true)
      expect(sent['read']).toHaveLength(2)
      expect(confirmButton().classList).toContain('ant-btn-loading')
    }, HELD_WAIT)
    confirmButton().click()
    expect(sent['withdraw']).toHaveLength(1)
    reread.open()
    await findBy(app, () => {
      expect(confirmButton().classList).not.toContain('ant-btn-loading')
    })
    await click(app, confirmButton())
    await findBy(app, () => {
      expect(sent['withdraw']).toMatchObject([{ expectedVersion: 2 }, { expectedVersion: 2 }])
      expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    })
  })

  it('keeps the refusal and the block when the reread fails, with a retry for the read', async () => {
    const { app, panel, sent } = await branchRecipe('/operations/recipes/v-1', {
      reads: (_, call) => {
        if (call === 1) throw new ConnectError('down', Code.Internal)
        return { versions: [OWN], effective: OWN }
      },
      withdrawFailures: (call) => (call === 0 ? new ConnectError('changed', Code.Aborted) : undefined),
    })
    await click(app, await findBy(app, () => byText(panel, 'button', 'Rút công thức riêng')))
    await click(app, confirmButton())
    await findBy(app, () => {
      expect(sent['read']).toHaveLength(2)
      expect(hasText(alertDialog(), 'Không tải lại được công thức tại chi nhánh.')).toBe(true)
    })
    // The refusal stays, and nothing is sent before a read succeeds.
    expect(hasText(alertDialog(), 'Công thức riêng vừa được thay đổi ở nơi khác.')).toBe(true)
    await click(app, confirmButton())
    expect(sent['withdraw']).toHaveLength(1)
    await click(app, byText(alertDialog(), 'button', 'Tải lại'))
    await findBy(app, () => {
      expect(sent['read']).toHaveLength(3)
      expect(hasText(alertDialog(), 'Không tải lại được công thức tại chi nhánh.')).toBe(false)
    })
    await click(app, confirmButton())
    await findBy(app, () => {
      expect(sent['withdraw']).toHaveLength(2)
      expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    })
  })

  it('keeps the branch publishing disabled until the branch recipe shows the version published', async () => {
    const reload = gate()
    const PUBLISHED: RecipeInit = { ...OWN, id: 'r-b3', version: 3 }
    const { app, panel, sent } = await branchRecipe('/operations/recipes/v-1', {
      publishAnswer: { recipe: PUBLISHED },
      reads: async (_, call) => {
        if (call === 0) return { versions: [OWN], effective: OWN }
        await reload.promise
        return { versions: [PUBLISHED, OWN], effective: PUBLISHED }
      },
    })
    // The held read keeps the application busy: wait for the screen without waiting for it to settle.
    await publishChanged(app, panel, 'Ban hành phiên bản riêng 3')
    await vi.waitFor(() => {
      expect(sent['publish']).toHaveLength(1)
      // The label still comes from the history before; publishing waits for the read.
      expect((byText(panel, 'button', 'Ban hành phiên bản riêng 3') as HTMLButtonElement).disabled).toBe(true)
    }, HELD_WAIT)
    byText(panel, 'button', 'Ban hành phiên bản riêng 3').click()
    expect(sent['publish']).toHaveLength(1)
    reload.open()
    await expectPublishable(app, panel, 'Ban hành phiên bản riêng 4')
  })

  it.each([
    ['names no version', {}],
    ['names the version published', { recipe: { id: 'r-b2', variantId: 'v-1', branchId: 'b-1', version: 2, lines: [LINE] } }],
  ])('waits for the branch version, not a new company version in force there, when the answer %s', async (_, answer) => {
    const own: RecipeInit = { id: 'r-b2', variantId: 'v-1', branchId: 'b-1', version: 2, lines: [LINE] }
    const company2: RecipeInit = { ...COMPANY, id: 'r-3', version: 3, lines: [{ ...LINE, quantity: { milli: 30_000n } }] }
    // In force before: the company's version 2 (the branch's own version 1 withdrawn). The read after publishing shows
    // the company's version 3 instead, still without the branch's version 2; the read asked for again shows it.
    const reads = [
      { versions: [WITHDRAWN], effective: COMPANY },
      { versions: [WITHDRAWN], effective: company2 },
    ]
    const { app, panel, sent } = await branchRecipe('/operations/recipes/v-1', {
      publishAnswer: answer,
      reads: (_branch, call) => reads[call] ?? { versions: [own, WITHDRAWN], effective: own },
    })
    await publishChanged(app, panel, 'Ban hành phiên bản riêng 2')
    await findBy(app, () => {
      expect(sent['read']).toHaveLength(2)
      expect(hasText(panel, 'Đang chờ tải phiên bản vừa ban hành')).toBe(true)
      expect((byText(panel, 'button', 'Ban hành phiên bản riêng 2') as HTMLButtonElement).disabled).toBe(true)
    })
    // The draft is not replaced by the company's new version: it is the version published, or as it was sent.
    expect(panel.querySelector<HTMLInputElement>('#branch-line-quantity-0')?.value).toBe('recipe' in answer ? '18' : '21')
    await click(app, byText(panel, 'button', 'Tải lại'))
    await expectPublishable(app, panel, 'Ban hành phiên bản riêng 3')
    expect(sent['read']).toHaveLength(3)
  })

  it('does not take a version another author published meanwhile for the one named in the answer', async () => {
    // In force before: the branch's own version 1 (withdrawn, the company's version 2 applies). This publish became
    // version 3; another author's version 2 came in between, and the first read shows only that one.
    const theirs: RecipeInit = { id: 'r-b2', variantId: 'v-1', branchId: 'b-1', version: 2, lines: [LINE] }
    const mine: RecipeInit = { id: 'r-b3', variantId: 'v-1', branchId: 'b-1', version: 3, lines: [LINE] }
    const reads = [
      { versions: [WITHDRAWN], effective: COMPANY },
      { versions: [theirs, WITHDRAWN], effective: theirs },
    ]
    const { app, panel, sent } = await branchRecipe('/operations/recipes/v-1', {
      publishAnswer: { recipe: mine },
      reads: (_branch, call) => reads[call] ?? { versions: [mine, theirs, WITHDRAWN], effective: mine },
    })
    await publishChanged(app, panel, 'Ban hành phiên bản riêng 2')
    await findBy(app, () => {
      expect(sent['read']).toHaveLength(2)
      expect(hasText(panel, 'Đang chờ tải phiên bản vừa ban hành')).toBe(true)
      expect((byText(panel, 'button', 'Ban hành phiên bản riêng 3') as HTMLButtonElement).disabled).toBe(true)
    })
    await click(app, byText(panel, 'button', 'Tải lại'))
    await expectPublishable(app, panel, 'Ban hành phiên bản riêng 4')
    expect(sent['read']).toHaveLength(3)
  })

  it('takes the version published as read when it was withdrawn before the read', async () => {
    const published: RecipeInit = { ...OWN, id: 'r-b3', version: 3 }
    const withdrawn = { ...published, withdrawnAt: timestampFromDate(new Date(2026, 11, 19, 9, 0)) }
    const { app, panel } = await branchRecipe('/operations/recipes/v-1', {
      publishAnswer: { recipe: published },
      // Withdrawn by another manager before the read: the branch is back on the company's recipe.
      reads: (_branch, call) => (call === 0 ? { versions: [OWN], effective: OWN } : { versions: [withdrawn, OWN], effective: COMPANY }),
    })
    await publishChanged(app, panel, 'Ban hành phiên bản riêng 3')
    await findBy(app, () => {
      expect(hasText(panel, 'Đang chờ tải phiên bản vừa ban hành')).toBe(false)
      // The draft starts from the recipe in force there.
      expect(panel.querySelector<HTMLInputElement>('#branch-line-quantity-0')?.value).toBe('18')
    })
    await expectPublishable(app, panel, 'Ban hành phiên bản riêng 4')
  })

  it('reads the branch recipe again after a withdrawal refused as already withdrawn, and closes when it is gone', async () => {
    const gone = { ...OWN, withdrawnAt: timestampFromDate(new Date(2026, 11, 19, 9, 0)) }
    const { app, panel, sent } = await branchRecipe('/operations/recipes/v-1', {
      reads: (_branch, call) => (call === 0 ? { versions: [OWN], effective: OWN } : { versions: [gone], effective: COMPANY }),
      withdrawFailures: () => new ConnectError('already withdrawn', Code.FailedPrecondition),
    })
    await click(app, await findBy(app, () => byText(panel, 'button', 'Rút công thức riêng')))
    await click(app, confirmButton())
    await findBy(app, () => {
      expect(sent['read']).toHaveLength(2)
      expect(document.querySelector('[role="alertdialog"]')).toBeNull()
      expect(hasText(panel, 'Rút công thức riêng')).toBe(false)
    })
    expect(sent['withdraw']).toHaveLength(1)
  })

  it('lets a transient failure be retried at once', async () => {
    const { app, panel, sent } = await branchRecipe('/operations/recipes/v-1', {
      withdrawFailures: (call) => (call === 0 ? new ConnectError('down', Code.Unavailable) : undefined),
    })
    await click(app, await findBy(app, () => byText(panel, 'button', 'Rút công thức riêng')))
    await click(app, confirmButton())
    await findBy(app, () => {
      expect(alertDialog().querySelector('vs-error-alert')).not.toBeNull()
    })
    expect(sent['read']).toHaveLength(1)
    await click(app, confirmButton())
    await findBy(app, () => {
      expect(sent['withdraw']).toHaveLength(2)
      expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    })
  })

  it('closes the confirmation when the own version changes while it is open, and confirms the version shown', async () => {
    const NEWER: RecipeInit = { ...OWN, id: 'r-b3', version: 3 }
    const { app, panel, sent } = await branchRecipe('/operations/recipes/v-1', {
      reads: (_, call) => (call === 0 ? { versions: [OWN], effective: OWN } : { versions: [NEWER, OWN], effective: NEWER }),
    })
    await click(app, await findBy(app, () => byText(panel, 'button', 'Rút công thức riêng')))
    expect(hasText(await findBy(app, alertDialog), 'Phiên bản riêng 2')).toBe(true)
    // Another screen published version 3 meanwhile.
    TestBed.inject(QueryClient).invalidate(RecipeService)
    await findBy(app, () => {
      expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    })
    expect(sent['withdraw']).toEqual([])
    await click(app, byText(panel, 'button', 'Rút công thức riêng'))
    expect(hasText(await findBy(app, alertDialog), 'Phiên bản riêng 3')).toBe(true)
    await click(app, confirmButton())
    await findBy(app, () => {
      expect(sent['withdraw']).toMatchObject([{ branchId: 'b-1', expectedVersion: 3 }])
    })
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

  it('says nothing applies after withdrawing the own recipe of a modifier without a company recipe', async () => {
    const own = { ...OWN, variantId: undefined, modifierId: 'm-1' }
    const { app, panel } = await branchRecipe('/operations/recipes/modifiers/m-1', {
      company: [],
      branch: { versions: [own], effective: own },
    })
    await findBy(app, () => {
      expect(hasText(panel, 'Công ty chưa có công thức: khi rút công thức riêng, chi nhánh không còn công thức nào áp dụng.')).toBe(true)
    })
    expect(hasText(panel, 'chi nhánh dùng lại công thức của công ty')).toBe(false)
    await click(app, await findBy(app, () => byText(panel, 'button', 'Rút công thức riêng')))
    const dialog = await findBy(app, alertDialog)
    expect(hasText(dialog, 'chi nhánh Q1 không còn công thức nào áp dụng.')).toBe(true)
    expect(hasText(dialog, 'dùng công thức của công ty')).toBe(false)
    await click(app, byText(dialog, 'button', 'Rút công thức riêng'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã rút công thức riêng của chi nhánh.')).toBe(true)
    })
  })

  it('offers the withdrawal without the ingredient list, which only publishing needs', async () => {
    const { app, panel } = await branchRecipe('/operations/recipes/v-1', { codes: AT_Q1.filter((code) => code !== P.ingredientsRead) })
    await findBy(app, () => byText(panel, 'button', 'Rút công thức riêng'))
    expect(panel.querySelector('vs-recipe-publish-form')).toBeNull()
    expect(hasText(panel, 'Ban hành công thức riêng của chi nhánh')).toBe(false)
  })

  it('keeps a company draft being written when a branch withdrawal reloads the recipes', async () => {
    const { app, panel, sent } = await branchRecipe('/operations/recipes/v-1?branch=Q1', { scope: ScopeKind.GLOBAL })
    const quantity = await findBy(app, () => {
      const field = document.querySelector<HTMLInputElement>('#line-quantity-0')
      if (!field) throw new Error('no company draft')
      expect(field.value).toBe('18')
      return field
    })
    await type(app, quantity, '25')
    await click(app, await findBy(app, () => byText(panel, 'button', 'Rút công thức riêng')))
    await click(app, byText(await findBy(app, alertDialog), 'button', 'Rút công thức riêng'))
    await findBy(app, () => {
      expect(sent['withdraw']).toHaveLength(1)
      expect(sent['history']?.length).toBeGreaterThan(1)
    })
    await app.stable()
    // Looked up again: a draft started over would render new fields.
    expect(document.querySelector<HTMLInputElement>('#line-quantity-0')?.value).toBe('25')
  })

  it('reads another branch once chosen, without managing it for a reader', async () => {
    const AT_Q2: RecipeInit = { ...OWN, id: 'r-q2', branchId: 'b-2', version: 5 }
    const { app, panel, sent } = await branchRecipe('/operations/recipes/v-1', {
      scope: ScopeKind.GLOBAL,
      codes: [P.branchesRead, P.menuRead, P.recipesRead],
      reads: (branchId) => (branchId === 'b-2' ? { versions: [AT_Q2], effective: AT_Q2 } : { versions: [OWN], effective: OWN }),
    })
    const select = await findBy(app, () => fieldByLabel(panel, 'Chi nhánh') as HTMLSelectElement)
    select.value = 'Q2'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await findBy(app, () => {
      expect(sent['read']).toMatchObject([{ branchId: 'b-2' }])
      expect(hasText(panel, 'Đang áp dụng công thức riêng của chi nhánh, phiên bản 5.')).toBe(true)
    })
    expect(hasText(panel, 'Rút công thức riêng')).toBe(false)
    expect(panel.querySelector('vs-recipe-publish-form')).toBeNull()
  })
})
