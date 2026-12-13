import { useMutation, useTransport } from '@connectrpc/connect-query'
import type { Product } from '@vietstar/api-client/catalog'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { Button, Input, notify, Panel, PanelBody, PanelHeader } from '@vietstar/ui'
import { Upload } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ErrorAlert } from '../../../../components/error-alert'
import { FormField } from '../../../../components/form-field'
import { ACCEPTED_IMAGE_TYPES, MAX_PHOTOS, MAX_UPLOAD_BYTES } from '../../../../lib/catalog'
import { useStoreProduct } from '../use-store-product'
import { formatFileSize } from '../../../../lib/format'
import { useIdempotencyKey } from '../../../../lib/idempotency'
import { UPLOAD_TIMEOUT_MS, withDeadline } from '../../../../lib/transport'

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
    const fingerprint = `${product.id}|${product.version}|${file.name}|${file.size}|${file.lastModified}|${alt}`
    try {
      const response = await idempotency.run(fingerprint, async (idempotencyKey) =>
        upload.mutateAsync({
          productId: product.id,
          expectedVersion: product.version,
          content: new Uint8Array(await file.arrayBuffer()),
          altText: alt,
          idempotencyKey,
        }),
      )
      await store(response.product)
      notify.success(t('catalog.photos.uploaded'))
      setFile(null)
      setAltText('')
      if (fileInput.current) fileInput.current.value = ''
    } catch {
      // Shown above the form.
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
