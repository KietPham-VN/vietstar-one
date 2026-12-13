import { ProductStatus } from '@vietstar/api-client/catalog'
import { describe, expect, it } from 'vitest'
import { P, type PermissionCode } from '../../../core/identity/permissions'
import { productCapabilities } from './product-capabilities'

const ALL: PermissionCode[] = [P.productsUpdate, P.productsPublish, P.productsArchive, P.photosManage]
const holding = (codes: PermissionCode[]) => (code: PermissionCode) => codes.includes(code)
const product = (status: ProductStatus, photos = 1) => ({ status, images: Array.from({ length: photos }) })

describe('productCapabilities', () => {
  it('offers publish for drafts and unpublish for live products', () => {
    expect(productCapabilities(product(ProductStatus.DRAFT), holding(ALL)).transitions).toEqual(['publish', 'archive'])
    expect(productCapabilities(product(ProductStatus.PUBLISHED), holding(ALL)).transitions).toEqual(['unpublish', 'archive'])
    expect(productCapabilities(product(ProductStatus.ARCHIVED), holding(ALL)).transitions).toEqual(['restore'])
  })

  it('keeps archived products read-only', () => {
    const caps = productCapabilities(product(ProductStatus.ARCHIVED), holding(ALL))
    expect([caps.archived, caps.editable, caps.photosEditable]).toEqual([true, false, false])
  })

  it('needs the publish permission to change a live product', () => {
    const editor = holding([P.productsUpdate, P.photosManage])
    const live = productCapabilities(product(ProductStatus.PUBLISHED), editor)
    expect([live.mayChangeLive, live.editable, live.photosEditable, live.transitions]).toEqual([false, false, false, []])
    const draft = productCapabilities(product(ProductStatus.DRAFT), editor)
    expect([draft.mayChangeLive, draft.editable, draft.photosEditable]).toEqual([true, true, true])
  })

  it('flags drafts without photographs', () => {
    expect(productCapabilities(product(ProductStatus.DRAFT, 0), holding(ALL)).publishNeedsPhoto).toBe(true)
    expect(productCapabilities(product(ProductStatus.DRAFT, 1), holding(ALL)).publishNeedsPhoto).toBe(false)
    expect(productCapabilities(product(ProductStatus.PUBLISHED, 0), holding(ALL)).publishNeedsPhoto).toBe(false)
  })
})
