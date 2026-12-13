import { useMutation } from '@connectrpc/connect-query'
import type { Product, ProductImage } from '@vietstar/api-client/catalog'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { Badge, Button, EmptyState, notify, Panel, PanelHeader } from '@vietstar/ui'
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { ErrorAlert } from '../../../../components/error-alert'
import { MutationConfirmDialog } from '../../../../components/mutation-confirm-dialog'
import { useConfirmTarget } from '../../../../components/use-confirm-target'
import { useStoreProduct } from '../use-store-product'
import { UploadForm } from './upload-form'
import { AltTextForm } from './alt-text-form'

/** Upload, caption, order and delete product photographs. The first photo is the cover. */
export function ProductPhotos({ product, editable }: { product: Product; editable: boolean }) {
  const { t } = useTranslation()
  const store = useStoreProduct()
  const reorder = useMutation(ProductService.method.reorderProductImages)
  const remove = useMutation(ProductService.method.deleteProductImage)
  const removing = useConfirmTarget<ProductImage>()
  const images = product.images

  async function move(index: number, offset: -1 | 1) {
    const order = images.map((image) => image.id)
    const [moved] = order.splice(index, 1)
    order.splice(index + offset, 0, moved)
    try {
      const response = await reorder.mutateAsync({ productId: product.id, expectedVersion: product.version, imageIds: order })
      await store(response.product)
    } catch {
      // Shown above the list.
    }
  }

  async function confirmRemove() {
    const image = removing.target
    if (!image) return
    try {
      const response = await remove.mutateAsync({ productId: product.id, expectedVersion: product.version, imageId: image.id })
      await store(response.product)
      notify.success(t('catalog.photos.removed'))
      removing.close()
    } catch {
      // Shown in the dialog.
    }
  }

  return (
    <div className="space-y-4">
      {editable && <UploadForm product={product} />}
      <Panel>
        <PanelHeader title={t('catalog.photos.title')} description={t('catalog.photos.description')} />
        {reorder.error && (
          <div className="px-4 pt-3">
            <ErrorAlert error={reorder.error} />
          </div>
        )}
        {images.length === 0 ? (
          <EmptyState title={t('catalog.photos.empty')} description={editable ? t('catalog.photos.emptyHint') : undefined} />
        ) : (
          <ol className="divide-y divide-border">
            {images.map((image, index) => (
              <li key={image.id} className="flex flex-wrap items-start gap-4 px-4 py-3 sm:flex-nowrap">
                <img
                  src={image.thumbnailUrl}
                  alt={image.altText}
                  className="aspect-4/3 w-32 shrink-0 rounded-sm border border-border bg-surface-subtle object-cover"
                />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-label-lg text-foreground">{t('catalog.photos.position', { index: index + 1 })}</span>
                    {index === 0 && <Badge tone="primary">{t('catalog.photos.cover')}</Badge>}
                    <span className="text-body-sm text-muted tabular-nums">
                      {t('catalog.photos.dimensions', { width: image.width, height: image.height })}
                    </span>
                  </div>
                  <AltTextForm key={`${image.id}|${image.altText}`} product={product} image={image} index={index} editable={editable} />
                </div>
                {editable && (
                  <div className="flex shrink-0 gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t('catalog.photos.moveUp', { index: index + 1 })}
                      disabled={index === 0 || reorder.isPending}
                      onClick={() => void move(index, -1)}
                    >
                      <ArrowUp aria-hidden />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t('catalog.photos.moveDown', { index: index + 1 })}
                      disabled={index === images.length - 1 || reorder.isPending}
                      onClick={() => void move(index, 1)}
                    >
                      <ArrowDown aria-hidden />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t('catalog.photos.remove', { index: index + 1 })}
                      onClick={() => removing.open(image)}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
      </Panel>
      {removing.target && (
        <MutationConfirmDialog
          open
          onClose={removing.close}
          mutation={remove}
          title={t('catalog.photos.removeTitle')}
          description={t('catalog.photos.removeBody')}
          confirmLabel={t('common.delete')}
          destructive
          onConfirm={() => void confirmRemove()}
        >
          <img
            src={removing.target.thumbnailUrl}
            alt={removing.target.altText}
            className="aspect-4/3 w-40 rounded-sm border border-border object-cover"
          />
        </MutationConfirmDialog>
      )}
    </div>
  )
}
