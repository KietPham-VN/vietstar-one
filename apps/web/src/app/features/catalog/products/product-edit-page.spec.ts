import { create } from '@bufbuild/protobuf'
import { ProductCategory, ProductCondition, ProductSchema, ProductStatus } from '@vietstar/api-client/catalog'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { SystemService } from '@vietstar/api-client/system'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  alertDialog,
  byText,
  click,
  currentUser,
  fieldByLabel,
  findBy,
  hasText,
  PRELOAD_TIMEOUT_MS,
  preloadApp,
  type RenderedApp,
  renderApp,
  type,
} from '../../../../testing/render-app'
import { staffForms } from '../../../../testing/staff-forms'
import { P } from '../../../core/identity/permissions'

// Ported from 213da57:apps/web/src/features/catalog/admin/product-edit-page.test.tsx.

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

/** One draft product with a photo; status changes and saves bump its version. */
async function backend() {
  let product = create(ProductSchema, {
    id: 'p-1',
    slug: 'mahlkonig-ek43',
    name: 'Máy xay EK43',
    brand: 'Mahlkönig',
    category: ProductCategory.GRINDER,
    condition: ProductCondition.USED,
    status: ProductStatus.DRAFT,
    version: 1n,
    images: [{ id: 'img-1', position: 0, altText: 'Mặt trước', width: 1600, height: 1200 }],
  })
  const updates: { expectedVersion: bigint; name: string }[] = []
  const app = await renderApp('/admin/products/p-1', (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser([P.productsRead, P.productsUpdate, P.productsPublish]) })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    router.service(ProductService, {
      getProduct: () => ({ product }),
      publishProduct: (req) => {
        expect(req.expectedVersion).toBe(product.version)
        product = { ...product, status: ProductStatus.PUBLISHED, version: product.version + 1n }
        return { product }
      },
      updateProduct: (req) => {
        updates.push({ expectedVersion: req.expectedVersion, name: req.fields?.name ?? '' })
        product = { ...product, name: req.fields?.name ?? product.name, version: product.version + 1n }
        return { product }
      },
    })
  })
  return { app, updates }
}

const nameInput = (app: RenderedApp) => fieldByLabel(app.root, /^Tên sản phẩm/) as HTMLInputElement
const tab = (app: RenderedApp, name: RegExp) => byText(app.root, '[role="tab"]', name)

describe('product editor unsaved edits (D6)', () => {
  it('keeps edits across tab switches and a status change, then saves them on the new version', async () => {
    const { app, updates } = await backend()
    await findBy(app, () => {
      expect(nameInput(app).value).toBe('Máy xay EK43')
    })
    await type(app, nameInput(app), 'Máy xay EK43 (đã sửa)')

    // Switching tabs must not discard the form.
    await click(app, tab(app, /^Ảnh/))
    await click(app, tab(app, /^Thông tin$/))
    expect(nameInput(app).value).toBe('Máy xay EK43 (đã sửa)')

    // Publishing bumps the version; the form must keep the edits.
    await click(app, byText(app.root, 'button', 'Hiển thị lên website'))
    const dialog = await findBy(app, alertDialog)
    await click(app, byText(dialog, 'button', 'Hiển thị lên website'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã cập nhật trạng thái sản phẩm.')).toBe(true)
    })
    expect(nameInput(app).value).toBe('Máy xay EK43 (đã sửa)')
    expect(hasText(app.root, 'Đã được người khác thay đổi')).toBe(false)

    await click(app, byText(app.root, 'button', 'Lưu'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã lưu thay đổi.')).toBe(true)
    })
    expect(updates).toEqual([{ expectedVersion: 2n, name: 'Máy xay EK43 (đã sửa)' }])
    expect(nameInput(app).value).toBe('Máy xay EK43 (đã sửa)')
  })
})

describe('the price of a product', () => {
  it('reads in groups of three digits at the right of its field, as typed or not', async () => {
    const app = await renderApp('/admin/products/p-1', staffForms())
    const price = await findBy(app, () => fieldByLabel(app.root, 'Giá tham khảo (VND)') as HTMLInputElement)
    expect(price.value).toBe('128.000.000')
    expect(price.classList).toContain('text-right')
    await type(app, price, '99000000')
    await click(app, byText(app.root, 'button', 'Lưu'))
    await findBy(app, () => {
      expect(price.value).toBe('99.000.000')
    })
  })
})
