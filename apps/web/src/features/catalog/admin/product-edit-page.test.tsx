import { create } from '@bufbuild/protobuf'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { ProductCategory, ProductCondition, ProductSchema, ProductStatus } from '@vietstar/api-client/catalog'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { SystemService } from '@vietstar/api-client/system'
import { beforeEach, describe, expect, it } from 'vitest'
import { vi as viText } from '../../../i18n/vi'
import { clearCsrfToken } from '../../../lib/csrf'
import { P } from '../../../lib/permissions'
import { createTestApp, currentUser, renderApp } from '../../../test/render-app'

const editor = viText.catalog.editor

/** One draft product with a photo; status changes and saves bump its version. */
function backend() {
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
  const updates: Array<{ expectedVersion: bigint; name: string }> = []
  const app = createTestApp('/admin/products/p-1', (router) => {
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

const nameInput = () => screen.getByLabelText<HTMLInputElement>(new RegExp(viText.catalog.fields.name))

describe('product editor unsaved edits (D6)', () => {
  beforeEach(() => clearCsrfToken())

  it('keeps edits across tab switches and a status change, then saves them on the new version', async () => {
    const { app, updates } = backend()
    renderApp(app)
    expect(await screen.findByDisplayValue('Máy xay EK43')).toBeInTheDocument()
    fireEvent.change(nameInput(), { target: { value: 'Máy xay EK43 (đã sửa)' } })

    // Switching tabs used to unmount the form.
    fireEvent.mouseDown(screen.getByRole('tab', { name: /Ảnh/ }))
    fireEvent.mouseDown(screen.getByRole('tab', { name: editor.tabDetails }))
    expect(nameInput().value).toBe('Máy xay EK43 (đã sửa)')

    // Publishing bumps the version; the form used to be keyed by it.
    fireEvent.click(screen.getByRole('button', { name: editor.publish }))
    const dialog = await screen.findByRole('alertdialog')
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: editor.publish })))
    expect(await screen.findByText(viText.catalog.editor.statusChanged)).toBeInTheDocument()
    expect(nameInput().value).toBe('Máy xay EK43 (đã sửa)')
    expect(screen.queryByText(viText.common.changedElsewhereTitle)).not.toBeInTheDocument()

    await act(async () => fireEvent.click(screen.getByRole('button', { name: viText.common.save })))
    expect(await screen.findByText(editor.saved)).toBeInTheDocument()
    expect(updates).toEqual([{ expectedVersion: 2n, name: 'Máy xay EK43 (đã sửa)' }])
    expect(nameInput().value).toBe('Máy xay EK43 (đã sửa)')
  })
})
