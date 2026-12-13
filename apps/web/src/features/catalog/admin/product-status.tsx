import { ProductStatus } from '@vietstar/api-client/catalog'
import { Badge, type BadgeTone } from '@vietstar/ui'
import { statusLabel } from '../../../lib/catalog'

const tone: Record<ProductStatus, BadgeTone> = {
  [ProductStatus.UNSPECIFIED]: 'neutral',
  [ProductStatus.DRAFT]: 'warning',
  [ProductStatus.PUBLISHED]: 'success',
  [ProductStatus.ARCHIVED]: 'neutral',
}

export function ProductStatusBadge({ status }: { status: ProductStatus }) {
  return (
    <Badge dot tone={tone[status] ?? 'neutral'}>
      {statusLabel(status)}
    </Badge>
  )
}
