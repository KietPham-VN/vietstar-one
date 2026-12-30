import type { MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { type MenuItemSchema, MenuService, type ModifierGroupSchema } from '@vietstar/api-client/operations/menu'
import { RecipeService } from '@vietstar/api-client/operations/recipes'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  byText,
  click,
  currentUser,
  findBy,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
  renderApp,
  tableByCaption,
  texts,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

type Item = MessageInitShape<typeof MenuItemSchema>
type Group = MessageInitShape<typeof ModifierGroupSchema>

const COFFEE: Item = {
  id: 'i-1',
  name: 'Cà phê sữa',
  active: true,
  variants: [
    { id: 'v-1', name: 'M' },
    { id: 'v-2', name: 'L' },
  ],
}
const TOPPING: Group = {
  id: 'mg-1',
  name: 'Topping',
  active: true,
  modifiers: [
    { id: 'm-1', name: 'Trân châu', active: true },
    { id: 'm-2', name: 'Thạch', active: true },
    { id: 'm-3', name: 'Kem cũ', active: false },
  ],
}

interface Pages {
  /** The pages of items, by page token ('' for the first). */
  items?: Record<string, { items: Item[]; nextPageToken?: string }>
  groups?: Record<string, { modifierGroups: Group[]; nextPageToken?: string }>
  getRecipe?: (variantId: string) => object
}

/** The recipes page on the given pages; records the list requests and the sizes whose recipe was read. */
async function recipesPage(pages: Pages = {}) {
  const sent = { items: [] as Record<string, unknown>[], groups: [] as Record<string, unknown>[], recipes: [] as string[] }
  const app = await renderApp('/operations/recipes', (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser([P.recipesRead, P.menuRead]) })
    router.service(MenuService, {
      listMenuItems: (request) => {
        sent.items.push({ ...request })
        return (pages.items ?? { '': { items: [COFFEE] } })[request.pageToken] ?? { items: [] }
      },
      listModifierGroups: (request) => {
        sent.groups.push({ ...request })
        return (pages.groups ?? { '': { modifierGroups: [TOPPING] } })[request.pageToken] ?? { modifierGroups: [] }
      },
    })
    router.service(RecipeService, {
      getRecipe: (request) => {
        sent.recipes.push(request.variantId)
        if (pages.getRecipe) return pages.getRecipe(request.variantId)
        if (request.variantId === 'v-2') throw new ConnectError('none', Code.NotFound)
        return { recipe: { id: `r-${request.variantId}`, variantId: request.variantId, version: 4 } }
      },
      getRecipeHistory: (request) =>
        request.subject?.subject.value === 'm-1'
          ? { versions: [{ id: 'r-m', version: 2 }], effective: { id: 'r-m', version: 2 } }
          : { versions: [] },
    })
  })
  return { app, sent }
}

/** The panel holding the table with `caption`, for its own footer. */
function panelOf(root: HTMLElement, caption: string): HTMLElement {
  const panel = tableByCaption(root, caption).closest<HTMLElement>('vs-panel')
  if (!panel) throw new Error(`no panel around ${caption}`)
  return panel
}

describe('RecipesPage', () => {
  it('lists the sizes and the modifiers on sale with their current company version', async () => {
    const { app, sent } = await recipesPage()
    const modifiers = await findBy(app, () => {
      const table = tableByCaption(app.root, 'Công thức theo tùy chọn')
      expect(texts(table, 'tbody tr')).toEqual([
        expect.stringMatching(/^Trân châuToppingPhiên bản 2/),
        expect.stringMatching(/^ThạchToppingChưa có công thức công ty/),
      ])
      return table
    })
    expect(modifiers.querySelector('a')?.getAttribute('href')).toBe('/operations/recipes/modifiers/m-1')
    await findBy(app, () => {
      expect(texts(tableByCaption(app.root, 'Công thức theo cỡ món'), 'tbody tr')).toEqual([
        expect.stringMatching(/^Cà phê sữaMPhiên bản 4/),
        expect.stringMatching(/^Cà phê sữaLChưa có/),
      ])
    })
    // The server keeps to what is on sale and pages it; what fits one page has no footer.
    expect(sent.items).toMatchObject([{ activeOnly: true, pageSize: 25, pageToken: '' }])
    expect(sent.groups).toMatchObject([{ activeOnly: true, pageSize: 25, pageToken: '' }])
    expect(panelOf(app.root, 'Công thức theo cỡ món').querySelector('nav[aria-label="Phân trang"]')).toBeNull()
  })

  it('requests the next page of items with the first page token and reads the recipes of that page only', async () => {
    const { app, sent } = await recipesPage({
      items: {
        '': { items: [COFFEE], nextPageToken: 'items-2' },
        'items-2': { items: [{ id: 'i-2', name: 'Trà đào', active: true, variants: [{ id: 'v-9', name: '' }] }] },
      },
      groups: { '': { modifierGroups: [TOPPING], nextPageToken: 'groups-2' } },
    })
    const panel = await findBy(app, () => {
      expect(texts(tableByCaption(app.root, 'Công thức theo cỡ món'), 'tbody tr')).toHaveLength(2)
      return panelOf(app.root, 'Công thức theo cỡ món')
    })
    expect(sent.recipes.toSorted((a, b) => a.localeCompare(b))).toEqual(['v-1', 'v-2'])
    await click(app, byText(panel, 'button', 'Sau'))
    await findBy(app, () => {
      expect(texts(tableByCaption(app.root, 'Công thức theo cỡ món'), 'tbody tr')).toEqual([
        expect.stringMatching(/^Trà đàoMột cỡPhiên bản 4/),
      ])
      expect(hasPage(panel, 2)).toBe(true)
    })
    expect(sent.items).toMatchObject([{ pageToken: '' }, { activeOnly: true, pageSize: 25, pageToken: 'items-2' }])
    expect(sent.recipes.slice(2)).toEqual(['v-9'])
    // The modifiers keep their own page.
    expect(hasPage(panelOf(app.root, 'Công thức theo tùy chọn'), 1)).toBe(true)
  })

  it('pages the modifier groups on their own footer', async () => {
    const { app, sent } = await recipesPage({
      groups: {
        '': { modifierGroups: [TOPPING], nextPageToken: 'groups-2' },
        'groups-2': { modifierGroups: [{ id: 'mg-2', name: 'Đá', active: true, modifiers: [{ id: 'm-4', name: 'Ít đá', active: true }] }] },
      },
    })
    const panel = await findBy(app, () => {
      expect(texts(tableByCaption(app.root, 'Công thức theo tùy chọn'), 'tbody tr')).toHaveLength(2)
      return panelOf(app.root, 'Công thức theo tùy chọn')
    })
    await click(app, byText(panel, 'button', 'Sau'))
    await findBy(app, () => {
      expect(texts(tableByCaption(app.root, 'Công thức theo tùy chọn'), 'tbody tr')).toEqual([
        expect.stringMatching(/^Ít đáĐáChưa có công thức công ty/),
      ])
    })
    expect(sent.groups).toMatchObject([{ pageToken: '' }, { activeOnly: true, pageToken: 'groups-2' }])
    expect(sent.items).toHaveLength(1)
  })

  it('shows a failed recipe lookup above the table, which keeps its page, and retries only that lookup', async () => {
    let failing = true
    const { app, sent } = await recipesPage({
      items: {
        '': { items: [COFFEE], nextPageToken: 'items-2' },
        'items-2': { items: [{ id: 'i-2', name: 'Bạc xỉu', active: true, variants: [{ id: 'v-9', name: '' }] }] },
      },
      getRecipe: (variantId) => {
        if (variantId === 'v-9' && failing) throw new ConnectError('down', Code.Internal)
        return { recipe: { id: `r-${variantId}`, variantId, version: 1 } }
      },
    })
    const panel = await findBy(app, () => {
      expect(texts(tableByCaption(app.root, 'Công thức theo cỡ món'), 'tbody tr')).toHaveLength(2)
      return panelOf(app.root, 'Công thức theo cỡ món')
    })
    await click(app, byText(panel, 'button', 'Sau'))
    await findBy(app, () => {
      expect(panel.querySelector('vs-error-alert')).not.toBeNull()
      expect(texts(tableByCaption(app.root, 'Công thức theo cỡ món'), 'tbody tr')).toEqual([
        expect.stringMatching(/^Bạc xỉuMột cỡChưa tải được/),
      ])
      expect(hasPage(panel, 2)).toBe(true)
    })
    failing = false
    await click(app, byText(panel, 'button', 'Thử lại'))
    await findBy(app, () => {
      expect(texts(tableByCaption(app.root, 'Công thức theo cỡ món'), 'tbody tr')).toEqual([
        expect.stringMatching(/^Bạc xỉuMột cỡPhiên bản 1/),
      ])
    })
    expect(hasPage(panel, 2)).toBe(true)
    expect(panel.querySelector('vs-error-alert')).toBeNull()
    expect(sent.items).toHaveLength(2)
    expect(sent.recipes.filter((id) => id === 'v-9')).toHaveLength(2)
  })

  it('offers no retry for a recipe lookup refused as not permitted', async () => {
    const { app } = await recipesPage({
      getRecipe: () => {
        throw new ConnectError('denied', Code.PermissionDenied)
      },
    })
    const panel = await findBy(app, () => {
      const found = panelOf(app.root, 'Công thức theo cỡ món')
      expect(found.querySelector('vs-error-alert')).not.toBeNull()
      return found
    })
    expect([...panel.querySelectorAll('button')].some((button) => button.textContent.trim() === 'Thử lại')).toBe(false)
  })

  it('says when a page of modifier groups has no modifier on sale', async () => {
    const { app } = await recipesPage({
      groups: {
        '': { modifierGroups: [{ id: 'mg-3', name: 'Cũ', active: true, modifiers: [{ id: 'm-9', name: 'Hết bán', active: false }] }] },
      },
    })
    await findBy(app, () => {
      expect(panelOf(app.root, 'Công thức theo tùy chọn').textContent).toContain('Trang này không có tùy chọn đang bán')
    })
  })
})

/** Whether the footer in `root` shows page `n`. */
function hasPage(root: HTMLElement, n: number): boolean {
  return root.querySelector('nav[aria-label="Phân trang"]')?.textContent.includes(`Trang ${n}`) ?? false
}
