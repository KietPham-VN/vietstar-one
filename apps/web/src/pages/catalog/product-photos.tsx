import { useMutation, useTransport } from '@connectrpc/connect-query'
import type { Product, ProductImage } from '@vietstar/api-client/catalog'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { Badge, Button, ConfirmDialog, EmptyState, Input, notify, Panel, PanelBody, PanelHeader } from '@vietstar/ui'
import { ArrowDown, ArrowUp, Trash2, Upload } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ErrorAlert } from '../../components/error-alert'
import { FormField } from '../../components/form-field'
import { ACCEPTED_IMAGE_TYPES, MAX_PHOTOS, MAX_UPLOAD_BYTES } from '../../lib/catalog'
import { useStoreProduct } from '../../lib/catalog-cache'
import { formatFileSize } from '../../lib/format'
import { useIdempotencyKey } from '../../lib/idempotency'
import { UPLOAD_TIMEOUT_MS, withDeadline } from '../../lib/transport'

/** Upload, caption, order and delete product photographs. The first photo is the cover. */
export function ProductPhotos({ product, editable }: { product: Product; editable: boolean }) {
  const { t } = useTranslation()
  const store = useStoreProduct()
  const reorder = useMutation(ProductService.method.reorderProductImages)
  const remove = useMutation(ProductService.method.deleteProductImage)
  const [removing, setRemoving] = useState<ProductImage | null>(null)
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
    if (!removing) return
    try {
      const response = await remove.mutateAsync({ productId: product.id, expectedVersion: product.version, imageId: removing.id })
      await store(response.product)
      notify.success(t('catalog.photos.removed'))
      setRemoving(null)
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
                      onClick={() => setRemoving(image)}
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
      {removing && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              remove.reset()
              setRemoving(null)
            }
          }}
          title={t('catalog.photos.removeTitle')}
          description={t('catalog.photos.removeBody')}
          confirmLabel={t('common.delete')}
          cancelLabel={t('common.cancel')}
          destructive
          pending={remove.isPending}
          onConfirm={() => void confirmRemove()}
        >
          <img src={removing.thumbnailUrl} alt={removing.altText} className="aspect-4/3 w-40 rounded-sm border border-border object-cover" />
          {remove.error && <ErrorAlert error={remove.error} className="mt-3" />}
        </ConfirmDialog>
      )}
    </div>
  )
}

export function UploadForm({ product }: { product: Product }) {
  const { t, i18n } = useTranslation()
  const store = useStoreProduct()
  // Uploads carry up to 10 MB and may wait for a processing slot, so they get
  // a longer deadline than ordinary calls. The idempotency key makes a retry
  // after a timeout safe.
  const transport = useTransport()
  const uploadTransport = useMemo(() => withDeadline(transport, UPLOAD_TIMEOUT_MS), [transport])
  const upload = useMutation(ProductService.method.uploadProductImage, { transport: uploadTransport })
  const idempotency = useIdempotencyKey()
  const fileInput = useRef<HTMLInputElement>(null)
  // Set synchronously when a submission starts: reading the file takes time
  // before the mutation is pending, and a second submit must not slip in.
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [altText, setAltText] = useState('')
  const [fileError, setFileError] = useState<string | null>(null)
  const full = product.images.length >= MAX_PHOTOS
  const fileDetails = file ? { name: file.name, size: formatFileSize(file.size, i18n.language) } : null

  function choose(next: File | null) {
    setFile(next)
    if (!next) setFileError(null)
    else if (!(ACCEPTED_IMAGE_TYPES as readonly string[]).includes(next.type)) setFileError(t('catalog.photos.fileType'))
    else if (next.size > MAX_UPLOAD_BYTES) setFileError(t('catalog.photos.fileSize'))
    else setFileError(null)
  }

  async function submit() {
    if (submitting.current) return
    if (!file) {
      setFileError(t('catalog.photos.fileRequired'))
      return
    }
    if (fileError) return
    submitting.current = true
    setBusy(true)
    const alt = altText.trim()
    const idempotencyKey = idempotency.keyFor(`${product.id}|${product.version}|${file.name}|${file.size}|${file.lastModified}|${alt}`)
    try {
      const content = new Uint8Array(await file.arrayBuffer())
      const response = await upload.mutateAsync({
        productId: product.id,
        expectedVersion: product.version,
        content,
        altText: alt,
        idempotencyKey,
      })
      idempotency.settle()
      await store(response.product)
      notify.success(t('catalog.photos.uploaded'))
      setFile(null)
      setAltText('')
      if (fileInput.current) fileInput.current.value = ''
    } catch (error) {
      idempotency.settle(error)
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return (
    <Panel>
      <PanelHeader title={t('catalog.photos.upload')} />
      <form
        noValidate
        aria-busy={busy}
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <PanelBody className="space-y-4">
          {full && <p className="text-body-md text-muted">{t('catalog.photos.limitReached')}</p>}
          {upload.error && <ErrorAlert error={upload.error} />}
          <fieldset disabled={full || busy} className="grid gap-4 sm:grid-cols-2">
            <FormField
              id="photo-file"
              label={t('catalog.photos.chooseFile')}
              required
              hint={fileDetails && !fileError ? t('catalog.photos.selectedFile', fileDetails) : undefined}
              errors={fileError ? [fileError] : []}
            >
              <input
                ref={fileInput}
                id="photo-file"
                type="file"
                accept={ACCEPTED_IMAGE_TYPES.join(',')}
                onChange={(e) => choose(e.target.files?.[0] ?? null)}
                className="block w-full cursor-pointer rounded-sm border border-border-strong bg-surface text-body-md text-foreground file:mr-3 file:h-9 file:cursor-pointer file:border-0 file:border-r file:border-border file:bg-surface-subtle file:px-3 file:text-label-lg file:text-foreground"
              />
            </FormField>
            <FormField id="photo-alt" label={t('catalog.photos.altText')} hint={t('catalog.photos.altHint')}>
              <Input id="photo-alt" maxLength={200} value={altText} onChange={(e) => setAltText(e.target.value)} />
            </FormField>
          </fieldset>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={full} loading={busy}>
              <Upload aria-hidden />
              {busy ? t('catalog.photos.uploading') : t('catalog.photos.upload')}
            </Button>
            {/* Indeterminate: the button's spinner shows activity, this line announces it. */}
            <p role="status" aria-live="polite" className="text-body-md text-muted">
              {busy && fileDetails ? t('catalog.photos.uploadingStatus', fileDetails) : null}
            </p>
          </div>
        </PanelBody>
      </form>
    </Panel>
  )
}

function AltTextForm({ product, image, index, editable }: { product: Product; image: ProductImage; index: number; editable: boolean }) {
  const { t } = useTranslation()
  const store = useStoreProduct()
  const update = useMutation(ProductService.method.updateProductImage)
  const [value, setValue] = useState(image.altText)
  const id = `photo-alt-${image.id}`
  const changed = value.trim() !== image.altText

  if (!editable) return image.altText ? <p className="text-body-md text-foreground">{image.altText}</p> : null

  return (
    <form
      noValidate
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault()
        void update
          .mutateAsync({ productId: product.id, expectedVersion: product.version, imageId: image.id, altText: value.trim() })
          .then((response) => store(response.product))
          .catch(() => undefined)
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <FormField id={id} label={`${t('catalog.photos.altText')} (${index + 1})`} className="min-w-48 flex-1">
          <Input id={id} maxLength={200} value={value} onChange={(e) => setValue(e.target.value)} />
        </FormField>
        <Button type="submit" variant="secondary" disabled={!changed} loading={update.isPending}>
          {t('catalog.photos.saveAlt')}
        </Button>
      </div>
      {update.error && <ErrorAlert error={update.error} />}
    </form>
  )
}
