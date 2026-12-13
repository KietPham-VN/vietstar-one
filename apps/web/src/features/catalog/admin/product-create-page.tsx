import type { JSX } from 'react'
import { Code } from '@connectrpc/connect'
import { useMutation } from '@connectrpc/connect-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { buttonClasses, PageHeader } from '@vietstar/ui'
import { ProductForm } from './product-form'
import { EMPTY_PRODUCT, productFields } from './product-form-values'
import { ErrorAlert } from '../../../components/error-alert'
import { useStoreProduct } from './use-store-product'
import { useIdempotencyKey } from '../../../lib/idempotency'

export function ProductCreatePage(): JSX.Element {
  const navigate = useNavigate()
  const create = useMutation(ProductService.method.createProduct)
  const idempotency = useIdempotencyKey()
  const store = useStoreProduct()

  return (
    <div className="max-w-4xl">
      <PageHeader
        title="Thêm sản phẩm"
        description="Sản phẩm mới được lưu ở dạng bản nháp. Thêm ảnh rồi hiển thị lên website khi sẵn sàng."
      />
      <ProductForm
        initial={EMPTY_PRODUCT}
        autoSlug
        error={
          create.error && (
            <ErrorAlert error={create.error} overrides={{ [Code.AlreadyExists]: 'Slug này đã được dùng cho một sản phẩm khác.' }} />
          )
        }
        submitLabel="Tạo bản nháp"
        submittingLabel="Đang tạo…"
        onSubmit={async (values) => {
          const fields = productFields(values)
          const fingerprint = JSON.stringify(fields, (_, v) => (typeof v === 'bigint' ? v.toString() : v))
          try {
            const { product } = await idempotency.run(fingerprint, (idempotencyKey) => create.mutateAsync({ fields, idempotencyKey }))
            await store(product)
            if (product) {
              await navigate({
                to: '/admin/products/$productId',
                params: { productId: product.id },
                search: { created: true, tab: 'photos' },
              })
            }
          } catch {
            // Shown above the form.
          }
        }}
        footer={
          <Link to="/admin/products" className={buttonClasses('ghost')}>
            Hủy
          </Link>
        }
      />
    </div>
  )
}
