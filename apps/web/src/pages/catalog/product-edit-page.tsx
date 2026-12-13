import type { JSX } from 'react'
import { Code as RpcCode } from '@connectrpc/connect'
import { useMutation, useQuery } from '@connectrpc/connect-query'
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { type Product, ProductStatus } from '@vietstar/api-client/catalog'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { Alert, Button, buttonClasses, Code, ConfirmDialog, notify, PageHeader, Tabs, TabsContent, TabsList, TabsTrigger } from '@vietstar/ui'
import { Archive, ArrowLeft, ExternalLink, Eye, EyeOff, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useCan } from '../../auth/current-user-context'
import { ProductDetail } from '../../components/catalog/product-detail'
import { ProductForm } from '../../components/catalog/product-form'
import { productFields, productValues } from '../../lib/product-form-values'
import { ProductStatusBadge } from '../../components/catalog/product-status'
import { ErrorAlert } from '../../components/error-alert'
import { QueryState } from '../../components/states'
import { useStoreProduct } from '../../lib/catalog-cache'
import { P } from '../../lib/permissions'
import { ProductPhotos } from './product-photos'

export type ProductEditorTab = 'details' | 'photos' | 'preview'

export function ProductEditPage(): JSX.Element {
  const { productId } = useParams({ from: '/_app/admin/products/$productId' })
  const query = useQuery(ProductService.method.getProduct, { productId })
  const product = query.data?.product
  return <QueryState query={query}>{product && <ProductEditor product={product} />}</QueryState>
}

type Transition = 'publish' | 'unpublish' | 'archive' | 'restore'

function ProductEditor({ product }: { product: Product }) {
  const { t } = useTranslation()
  const can = useCan()
  const navigate = useNavigate()
  const { created, tab = 'details' } = useSearch({ from: '/_app/admin/products/$productId' })
  const store = useStoreProduct()
  const update = useMutation(ProductService.method.updateProduct)
  const publish = useMutation(ProductService.method.publishProduct)
  const unpublish = useMutation(ProductService.method.unpublishProduct)
  const archive = useMutation(ProductService.method.archiveProduct)
  const restore = useMutation(ProductService.method.restoreProduct)
  const transitions = { publish, unpublish, archive, restore }
  const [confirm, setConfirm] = useState<Transition | null>(null)
  const pending = confirm ? transitions[confirm] : null

  const archived = product.status === ProductStatus.ARCHIVED
  // Changes to a published product go live at once, so the server also
  // requires the permission to publish for them.
  const live = product.status === ProductStatus.PUBLISHED
  const mayChangeLive = !live || can(P.productsPublish)
  const editable = !archived && mayChangeLive && can(P.productsUpdate)
  const photosEditable = !archived && mayChangeLive && can(P.photosManage)
  const noPhotos = product.images.length === 0

  async function applyTransition() {
    if (!confirm) return
    try {
      const response = await transitions[confirm].mutateAsync({ productId: product.id, expectedVersion: product.version })
      await store(response.product)
      notify.success(t('catalog.editor.statusChanged'))
      setConfirm(null)
    } catch {
      // Shown in the dialog.
    }
  }

  const actions = (
    <>
      {product.status === ProductStatus.PUBLISHED && (
        <a href={`/products/${product.slug}`} target="_blank" rel="noopener" className={buttonClasses('secondary')}>
          <ExternalLink aria-hidden />
          {t('catalog.editor.viewPublic')}
        </a>
      )}
      {product.status === ProductStatus.DRAFT && can(P.productsPublish) && (
        <Button disabled={noPhotos} onClick={() => setConfirm('publish')}>
          <Eye aria-hidden />
          {t('catalog.editor.publish')}
        </Button>
      )}
      {product.status === ProductStatus.PUBLISHED && can(P.productsPublish) && (
        <Button variant="secondary" onClick={() => setConfirm('unpublish')}>
          <EyeOff aria-hidden />
          {t('catalog.editor.unpublish')}
        </Button>
      )}
      {!archived && can(P.productsArchive) && (
        <Button variant="destructive-outline" onClick={() => setConfirm('archive')}>
          <Archive aria-hidden />
          {t('catalog.editor.archive')}
        </Button>
      )}
      {archived && can(P.productsArchive) && (
        <Button variant="secondary" onClick={() => setConfirm('restore')}>
          <RotateCcw aria-hidden />
          {t('catalog.editor.restore')}
        </Button>
      )}
    </>
  )

  return (
    <>
      <Link to="/admin/products" className="mb-3 inline-flex items-center gap-1.5 text-label-lg text-primary underline-offset-2 hover:underline">
        <ArrowLeft aria-hidden className="size-4" />
        {t('catalog.list.title')}
      </Link>
      <PageHeader
        title={product.name}
        meta={
          <>
            <ProductStatusBadge status={product.status} />
            <Code className="text-muted">{product.slug}</Code>
          </>
        }
        actions={actions}
      />
      <div className="mb-4 space-y-2">
        {created && noPhotos ? (
          <Alert tone="success">{t('catalog.editor.created')}</Alert>
        ) : (
          product.status === ProductStatus.DRAFT &&
          noPhotos &&
          can(P.productsPublish) && <Alert tone="warning">{t('catalog.editor.publishNeedsPhoto')}</Alert>
        )}
        {archived && <Alert tone="info">{t('catalog.editor.archivedReadOnly')}</Alert>}
        {!archived && !mayChangeLive && <Alert tone="info">{t('catalog.editor.liveReadOnly')}</Alert>}
      </div>
      <Tabs
        value={tab}
        onValueChange={(value) =>
          void navigate({
            to: '/admin/products/$productId',
            params: { productId: product.id },
            search: { tab: value === 'details' ? undefined : (value as ProductEditorTab) },
            replace: true,
          })
        }
      >
        <TabsList>
          <TabsTrigger value="details">{t('catalog.editor.tabDetails')}</TabsTrigger>
          <TabsTrigger value="photos">{t('catalog.editor.tabPhotos', { count: product.images.length })}</TabsTrigger>
          <TabsTrigger value="preview">{t('catalog.editor.tabPreview')}</TabsTrigger>
        </TabsList>
        {/* Kept mounted so unsaved edits survive switching tabs. */}
        <TabsContent value="details" forceMount className="max-w-4xl pt-4 data-[state=inactive]:hidden">
          <ProductForm
            key={product.id}
            version={product.version}
            initial={productValues(product)}
            disabled={!editable}
            error={update.error && <ErrorAlert error={update.error} overrides={{ [RpcCode.AlreadyExists]: t('catalog.validation.slugTaken') }} />}
            submitLabel={t('common.save')}
            submittingLabel={t('common.saving')}
            onSubmit={async (values, expectedVersion) => {
              try {
                const response = await update.mutateAsync({
                  productId: product.id,
                  expectedVersion,
                  fields: productFields(values),
                })
                await store(response.product)
                notify.success(t('catalog.editor.saved'))
              } catch {
                // Shown above the form.
              }
            }}
          />
        </TabsContent>
        <TabsContent value="photos" className="max-w-4xl pt-4">
          <ProductPhotos product={product} editable={photosEditable} />
        </TabsContent>
        <TabsContent value="preview" className="pt-4">
          <Alert tone="info" className="mb-4">
            {t('catalog.editor.previewNote')}
          </Alert>
          <div className="rounded-md border border-border bg-background p-4 sm:p-6">
            <ProductDetail product={product} headingLevel={2} />
          </div>
        </TabsContent>
      </Tabs>

      {confirm && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              pending?.reset()
              setConfirm(null)
            }
          }}
          title={t(`catalog.editor.${confirm}Title`)}
          description={t(`catalog.editor.${confirm}Body`, { name: product.name })}
          confirmLabel={t(`catalog.editor.${confirm}`)}
          cancelLabel={t('common.cancel')}
          destructive={confirm === 'archive'}
          pending={pending?.isPending}
          onConfirm={() => void applyTransition()}
        >
          {pending?.error && <ErrorAlert error={pending.error} />}
        </ConfirmDialog>
      )}
    </>
  )
}
