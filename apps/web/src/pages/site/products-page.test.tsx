import { screen, waitFor } from '@testing-library/react'
import { ProductCategory, ProductCondition } from '@vietstar/api-client/catalog'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { describe, expect, it } from 'vite-plus/test'
import type { CategoryCode, ConditionCode } from '../../lib/catalog'
import { createTestApp, renderApp } from '../../test/render-app'

/**
 * Issue #1: changing a catalog filter left the previous filter bar on the
 * page, so bars piled up. Exactly one filter bar must exist after any
 * sequence of filter changes, and it must show the current filter.
 */

type Filters = { q?: string; category?: CategoryCode; condition?: ConditionCode }

function catalogApp() {
  const requests: { search: string; category: ProductCategory; condition: ProductCondition }[] = []
  const app = createTestApp('/products', (router) => {
    router.service(PublicCatalogService, {
      getSiteContact: () => ({}),
      listPublishedProducts: (req) => {
        requests.push({ search: req.search, category: req.category, condition: req.condition })
        return { products: [], nextPageToken: '' }
      },
    })
  })
  return { app, requests }
}

async function filterTo(app: ReturnType<typeof catalogApp>['app'], search: Filters) {
  await app.router.navigate({ to: '/products', search })
}

function filterBars(): HTMLElement[] {
  return screen.queryAllByRole('search')
}

async function expectOneBar(search: string) {
  await waitFor(() => expect(filterBars()).toHaveLength(1))
  expect(screen.getByRole('searchbox')).toHaveValue(search)
}

describe('public catalog filters', () => {
  it('keeps one filter bar across repeated condition changes', async () => {
    const { app, requests } = catalogApp()
    renderApp(app)
    await expectOneBar('')

    for (const condition of ['new', 'refurbished', 'used', 'new'] as const) {
      await filterTo(app, { condition })
      await expectOneBar('')
    }
    // Returning to "new" is served from the query cache, so no fourth request.
    expect(requests.map((r) => r.condition)).toEqual([
      ProductCondition.UNSPECIFIED,
      ProductCondition.NEW,
      ProductCondition.REFURBISHED,
      ProductCondition.USED,
    ])
  })

  it('keeps one filter bar across repeated category changes', async () => {
    const { app, requests } = catalogApp()
    renderApp(app)
    await expectOneBar('')

    for (const category of ['grinder', 'espresso_machine', 'water_treatment'] as const) {
      await filterTo(app, { category })
      await expectOneBar('')
    }
    await waitFor(() => expect(requests.at(-1)?.category).toBe(ProductCategory.WATER_TREATMENT))
  })

  it('keeps one filter bar when search, category and condition combine and are cleared', async () => {
    const { app, requests } = catalogApp()
    renderApp(app)
    await expectOneBar('')

    await filterTo(app, { q: 'ek43' })
    await expectOneBar('ek43')
    await filterTo(app, { q: 'ek43', category: 'grinder' })
    await expectOneBar('ek43')
    await filterTo(app, { q: 'ek43', category: 'grinder', condition: 'used' })
    await expectOneBar('ek43')
    await waitFor(() =>
      expect(requests.at(-1)).toEqual({ search: 'ek43', category: ProductCategory.GRINDER, condition: ProductCondition.USED }),
    )

    // Clearing resets the same single bar.
    await filterTo(app, {})
    await expectOneBar('')
    expect(screen.queryByRole('link', { name: 'Xóa bộ lọc' })).not.toBeInTheDocument()
  })
})
