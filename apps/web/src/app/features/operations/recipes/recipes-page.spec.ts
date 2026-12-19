import { Code, ConnectError } from '@connectrpc/connect'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { MenuService } from '@vietstar/api-client/operations/menu'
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

describe('RecipesPage', () => {
  it('lists the sizes and the modifiers on sale with their current company version', async () => {
    const app = await renderApp('/operations/recipes', (router) => {
      router.service(AuthService, { getCurrentUser: () => currentUser([P.recipesRead, P.menuRead]) })
      router.service(MenuService, {
        getMenu: () => ({
          items: [
            {
              id: 'i-1',
              name: 'Cà phê sữa',
              active: true,
              variants: [
                { id: 'v-1', name: 'M' },
                { id: 'v-2', name: 'L' },
              ],
            },
            { id: 'i-2', name: 'Bạc xỉu cũ', active: false, variants: [{ id: 'v-3', name: '' }] },
          ],
          modifierGroups: [
            {
              id: 'mg-1',
              name: 'Topping',
              active: true,
              modifiers: [
                { id: 'm-1', name: 'Trân châu', active: true },
                { id: 'm-2', name: 'Thạch', active: true },
                { id: 'm-3', name: 'Kem cũ', active: false },
              ],
            },
            { id: 'mg-2', name: 'Đá', active: false, modifiers: [{ id: 'm-4', name: 'Ít đá', active: true }] },
          ],
        }),
      })
      router.service(RecipeService, {
        getRecipe: (request) => {
          if (request.variantId === 'v-2') throw new ConnectError('none', Code.NotFound)
          return { recipe: { id: 'r-1', variantId: request.variantId, version: 4 } }
        },
        getRecipeHistory: (request) =>
          request.subject?.subject.value === 'm-1'
            ? { versions: [{ id: 'r-m', version: 2 }], effective: { id: 'r-m', version: 2 } }
            : { versions: [] },
      })
    })
    const modifiers = await findBy(app, () => {
      const table = tableByCaption(app.root, 'Công thức theo tùy chọn')
      expect(texts(table, 'tbody tr')).toHaveLength(2)
      return table
    })
    expect(texts(modifiers, 'tbody tr')).toEqual([
      expect.stringMatching(/^Trân châuToppingPhiên bản 2/),
      expect.stringMatching(/^ThạchToppingChưa có công thức công ty/),
    ])
    expect(modifiers.querySelector('a')?.getAttribute('href')).toBe('/operations/recipes/modifiers/m-1')
    expect(texts(tableByCaption(app.root, 'Công thức theo cỡ món'), 'tbody tr')).toEqual([
      expect.stringMatching(/^Cà phê sữaMPhiên bản 4/),
      expect.stringMatching(/^Cà phê sữaLChưa có/),
    ])
  })

  it('shows a failed recipe load with a retry that loads them again', async () => {
    let calls = 0
    const app = await renderApp('/operations/recipes', (router) => {
      router.service(AuthService, { getCurrentUser: () => currentUser([P.recipesRead, P.menuRead]) })
      router.service(MenuService, {
        getMenu: () => ({ items: [{ id: 'i-1', name: 'Bạc xỉu', active: true, variants: [{ id: 'v-1', name: '' }] }] }),
      })
      router.service(RecipeService, {
        getRecipe: () => {
          calls++
          if (calls === 1) throw new ConnectError('down', Code.Internal)
          return { recipe: { id: 'r-1', variantId: 'v-1', version: 1 } }
        },
      })
    })
    await click(app, await findBy(app, () => byText(app.root, 'button', 'Thử lại')))
    await findBy(app, () => {
      expect(texts(tableByCaption(app.root, 'Công thức theo cỡ món'), 'tbody tr')).toEqual([
        expect.stringMatching(/^Bạc xỉuMột cỡPhiên bản 1/),
      ])
    })
  })
})
