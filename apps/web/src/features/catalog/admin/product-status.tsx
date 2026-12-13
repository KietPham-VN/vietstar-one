import { ProductStatus } from '@vietstar/api-client/catalog'
import { Badge, type BadgeTone } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { statusLabel } from '../../../lib/catalog'

const tone: Record<ProductStatus, BadgeTone> = {
  [ProductStatus.UNSPECIFIED]: 'neutral',
  [ProductStatus.DRAFT]: 'warning',
  [ProductStatus.PUBLISHED]: 'success',
  [ProductStatus.ARCHIVED]: 'neutral',
}

export function ProductStatusBadge({ status }: { status: ProductStatus }) {
  const { t } = useTranslation()
  return (
    <Badge dot tone={tone[status] ?? 'neutral'}>
      {statusLabel(status, t)}
    </Badge>
  )
}
