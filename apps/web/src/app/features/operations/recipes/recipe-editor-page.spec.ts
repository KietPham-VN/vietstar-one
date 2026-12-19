import { Code, ConnectError } from '@connectrpc/connect'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { InventoryService } from '@vietstar/api-client/operations/inventory'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { RecipeService } from '@vietstar/api-client/operations/recipes'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { SystemService } from '@vietstar/api-client/system'
import { beforeAll, describe, expect, it } from 'vitest'
import { currentUser, findBy, hasText, renderApp, preloadApp, PRELOAD_TIMEOUT_MS } from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const PUBLISHER = [P.recipesRead, P.recipesManage, P.ingredientsRead, P.menuRead]

async function editor(listIngredients: () => object) {
  return renderApp('/operations/recipes/v-1', (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser(PUBLISHER) })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    router.service(MenuService, {
      getMenu: () => ({ items: [{ id: 'i-1', name: 'Cà phê sữa', variants: [{ id: 'v-1', name: 'M' }] }] }),
    })
    router.service(RecipeService, {
      getRecipe: () => ({
        recipe: {
          variantId: 'v-1',
          version: 2,
          lines: [{ ingredientId: 'g-1', ingredientName: 'Cà phê hạt', quantity: { milli: 18_000n }, baseUnit: BaseUnit.GRAM }],
        },
      }),
    })
    router.service(InventoryService, { listIngredients })
  })
}

describe('RecipeEditorPage', () => {
  it('keeps the current version readable when the ingredient list fails, with the error in the publishing form', async () => {
    const app = await editor(() => {
      throw new ConnectError('down', Code.Unavailable)
    })
    await findBy(app, () => {
      expect(hasText(app.root, 'Phiên bản hiện hành 2')).toBe(true)
      expect(hasText(app.root, 'Cà phê hạt')).toBe(true)
      expect(hasText(app.root, 'Ban hành phiên bản mới')).toBe(true)
      expect(app.root.querySelector('vs-error-state')).not.toBeNull()
    })
    expect(app.root.querySelector('#line-ingredient-0')).toBeNull()
  })

  it('shows the publishing form once the ingredient list loads', async () => {
    const app = await editor(() => ({ ingredients: [{ id: 'g-1', name: 'Cà phê hạt', baseUnit: BaseUnit.GRAM, active: true }] }))
    await findBy(app, () => {
      expect(app.root.querySelector('#line-ingredient-0')).not.toBeNull()
    })
    expect(hasText(app.root, 'Phiên bản hiện hành 2')).toBe(true)
  })
})
