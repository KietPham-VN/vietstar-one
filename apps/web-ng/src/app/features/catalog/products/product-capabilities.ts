import { ProductStatus } from '@vietstar/api-client/catalog'
import { P, type PermissionCode } from '../../../core/identity/permissions'

export type Transition = 'publish' | 'unpublish' | 'archive' | 'restore'

/** What the editor offers for one product; UX only, the server enforces the same rules. */
export interface ProductCapabilities {
  archived: boolean
  /** Edits to a published product go live at once, so they need the publish permission too. */
  mayChangeLive: boolean
  editable: boolean
  photosEditable: boolean
  /** Status changes offered to this user, in display order. */
  transitions: Transition[]
  /** A draft without photographs cannot be published yet. */
  publishNeedsPhoto: boolean
}

export function productCapabilities(
  product: { status: ProductStatus; images: readonly unknown[] },
  can: (code: PermissionCode) => boolean,
): ProductCapabilities {
  const archived = product.status === ProductStatus.ARCHIVED
  const live = product.status === ProductStatus.PUBLISHED
  const draft = product.status === ProductStatus.DRAFT
  const mayChangeLive = !live || can(P.productsPublish)
  const transitions: Transition[] = []
  if (draft && can(P.productsPublish)) transitions.push('publish')
  if (live && can(P.productsPublish)) transitions.push('unpublish')
  if (can(P.productsArchive)) transitions.push(archived ? 'restore' : 'archive')
  return {
    archived,
    mayChangeLive,
    editable: !archived && mayChangeLive && can(P.productsUpdate),
    photosEditable: !archived && mayChangeLive && can(P.photosManage),
    transitions,
    publishNeedsPhoto: draft && product.images.length === 0,
  }
}
