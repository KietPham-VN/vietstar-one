import type { JSX } from 'react'
import { Code } from '@connectrpc/connect'
import { useMutation } from '@connectrpc/connect-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { buttonClasses, PageHeader } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { ProductForm } from '../../components/catalog/product-form'
import { EMPTY_PRODUCT, productFields } from '../../lib/product-form-values'
import { ErrorAlert } from '../../components/error-alert'
import { useStoreProduct } from '../../lib/catalog-cache'
import { useIdempotencyKey } from '../../lib/idempotency'

export function ProductCreatePage(): JSX.Element {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const create = useMutation(ProductService.method.createProduct)
  const idempotency = useIdempotencyKey()
  const store = useStoreProduct()

  return (
    <div className="max-w-4xl">
      <PageHeader title={t('catalog.create.title')} description={t('catalog.create.description')} />
      <ProductForm
        initial={EMPTY_PRODUCT}
        autoSlug
        error={create.error && <ErrorAlert error={create.error} overrides={{ [Code.AlreadyExists]: t('catalog.validation.slugTaken') }} />}
        submitLabel={t('catalog.create.submit')}
        submittingLabel={t('catalog.create.submitting')}
        onSubmit={async (values) => {
          const fields = productFields(values)
          const idempotencyKey = idempotency.keyFor(JSON.stringify(fields, (_, v) => (typeof v === 'bigint' ? v.toString() : v)))
          try {
            const { product } = await create.mutateAsync({ fields, idempotencyKey })
            idempotency.settle()
            await store(product)
            if (product) {
              await navigate({ to: '/admin/products/$productId', params: { productId: product.id }, search: { created: true, tab: 'photos' } })
            }
          } catch (error) {
            idempotency.settle(error)
          }
        }}
        footer={
          <Link to="/admin/products" className={buttonClasses('ghost')}>
            {t('common.cancel')}
          </Link>
        }
      />
    </div>
  )
}
