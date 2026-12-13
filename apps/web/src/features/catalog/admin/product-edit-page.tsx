import { PRODUCT_TRANSITIONS } from './product-transition-copy'
import type { JSX } from 'react'
import { Code as RpcCode } from '@connectrpc/connect'
import { useMutation, useQuery } from '@connectrpc/connect-query'
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { type Product, ProductStatus } from '@vietstar/api-client/catalog'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { Alert, Code, notify, PageHeader, Tabs, TabsContent, TabsList, TabsTrigger } from '@vietstar/ui'
import { ArrowLeft } from 'lucide-react'
import { useCan } from '../../../auth/current-user-context'
import { ProductDetail } from '../../../components/catalog/product-detail'
import { ProductForm } from './product-form'
import { productFields, productValues } from './product-form-values'
import { ProductStatusBadge } from './product-status'
import { ErrorAlert } from '../../../components/error-alert'
import { MutationConfirmDialog } from '../../../components/mutation-confirm-dialog'
import { useConfirmTarget } from '../../../components/use-confirm-target'
import { QueryState } from '../../../components/states'
import { useStoreProduct } from './use-store-product'
import { P } from '../../../lib/permissions'
import { ProductPhotos } from './photos/product-photos'
import { productCapabilities, type Transition } from './product-capabilities'
import type { ProductEditorTab } from './search'
import { ProductStatusActions } from './product-status-actions'

export function ProductEditPage(): JSX.Element {
  const { productId } = useParams({ from: '/_app/admin/products/$productId' })
  const query = useQuery(ProductService.method.getProduct, { productId })
  const product = query.data?.product
  return <QueryState query={query}>{product && <ProductEditor product={product} />}</QueryState>
}

function ProductEditor({ product }: { product: Product }) {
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
  const confirming = useConfirmTarget<Transition>()
  const confirm = confirming.target

  const capabilities = productCapabilities(product, can)
  const { archived, mayChangeLive, editable, photosEditable } = capabilities
  const noPhotos = product.images.length === 0

  async function applyTransition() {
    if (!confirm) return
    try {
      const response = await transitions[confirm].mutateAsync({ productId: product.id, expectedVersion: product.version })
      await store(response.product)
      notify.success('Đã cập nhật trạng thái sản phẩm.')
      confirming.close()
    } catch {
      // Shown in the dialog.
    }
  }

  return (
    <>
      <Link
        to="/admin/products"
        className="mb-3 inline-flex items-center gap-1.5 text-label-lg text-primary underline-offset-2 hover:underline"
      >
        <ArrowLeft aria-hidden className="size-4" />
        Sản phẩm
      </Link>
      <PageHeader
        title={product.name}
        meta={
          <>
            <ProductStatusBadge status={product.status} />
            <Code className="text-muted">{product.slug}</Code>
          </>
        }
        actions={
          <ProductStatusActions
            product={product}
            capabilities={capabilities}
            live={product.status === ProductStatus.PUBLISHED}
            onTransition={confirming.open}
          />
        }
      />
      <div className="mb-4 space-y-2">
        {created && noPhotos ? (
          <Alert tone="success">Đã tạo bản nháp. Hãy thêm ít nhất một ảnh trước khi hiển thị lên website.</Alert>
        ) : (
          capabilities.publishNeedsPhoto &&
          can(P.productsPublish) && <Alert tone="warning">Cần ít nhất một ảnh trước khi hiển thị lên website.</Alert>
        )}
        {archived && <Alert tone="info">Sản phẩm đã lưu trữ chỉ có thể xem. Khôi phục để chỉnh sửa.</Alert>}
        {!archived && !mayChangeLive && (
          <Alert tone="info">Sản phẩm đang hiển thị trên website. Thay đổi sẽ xuất hiện ngay, nên cần thêm quyền hiển thị sản phẩm.</Alert>
        )}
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
          <TabsTrigger value="details">Thông tin</TabsTrigger>
          <TabsTrigger value="photos">{`Ảnh (${product.images.length})`}</TabsTrigger>
          <TabsTrigger value="preview">Xem trước</TabsTrigger>
        </TabsList>
        {/* Kept mounted so unsaved edits survive switching tabs. */}
        <TabsContent value="details" forceMount className="max-w-4xl pt-4 data-[state=inactive]:hidden">
          <ProductForm
            key={product.id}
            version={product.version}
            initial={productValues(product)}
            disabled={!editable}
            error={
              update.error && (
                <ErrorAlert error={update.error} overrides={{ [RpcCode.AlreadyExists]: 'Slug này đã được dùng cho một sản phẩm khác.' }} />
              )
            }
            submitLabel="Lưu"
            submittingLabel="Đang lưu…"
            onSubmit={async (values, expectedVersion) => {
              try {
                const response = await update.mutateAsync({
                  productId: product.id,
                  expectedVersion,
                  fields: productFields(values),
                })
                await store(response.product)
                notify.success('Đã lưu thay đổi.')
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
            Bản xem trước dùng dữ liệu hiện tại, kể cả khi sản phẩm chưa hiển thị.
          </Alert>
          <div className="rounded-md border border-border bg-background p-4 sm:p-6">
            <ProductDetail product={product} headingLevel={2} />
          </div>
        </TabsContent>
      </Tabs>

      {confirm && (
        <MutationConfirmDialog
          open
          onClose={confirming.close}
          mutation={transitions[confirm]}
          title={PRODUCT_TRANSITIONS[confirm].title}
          description={PRODUCT_TRANSITIONS[confirm].description(product.name)}
          confirmLabel={PRODUCT_TRANSITIONS[confirm].label}
          destructive={confirm === 'archive'}
          onConfirm={() => void applyTransition()}
        />
      )}
    </>
  )
}
