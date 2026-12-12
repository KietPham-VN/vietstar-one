import type { JSX } from 'react'
import { Code } from '@connectrpc/connect'
import { useQuery } from '@connectrpc/connect-query'
import { Link, useParams } from '@tanstack/react-router'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { buttonClasses, Panel } from '@vietstar/ui'
import { ArrowLeft, Mail } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { ProductDetail } from '../../components/catalog/product-detail'
import { EmptyState, ErrorState, LoadingState } from '../../components/states'
import { hasCode } from '../../lib/errors'

export function ProductPage(): JSX.Element {
  const { t } = useTranslation()
  const { slug } = useParams({ from: '/_site/products/$slug' })
  const query = useQuery(PublicCatalogService.method.getPublishedProduct, { slug })
  const product = query.data?.product

  const back = (
    <Link to="/products" className="inline-flex items-center gap-1.5 text-label-lg text-primary underline-offset-2 hover:underline">
      <ArrowLeft aria-hidden className="size-4" />
      {t('site.product.back')}
    </Link>
  )

  let body: JSX.Element
  if (query.isPending) body = <LoadingState />
  else if (query.isError && hasCode(query.error, Code.NotFound)) {
    body = (
      <Panel>
        <EmptyState
          title={<h1 className="text-headline-md">{t('site.product.notFoundTitle')}</h1>}
          description={t('site.product.notFoundBody')}
        />
      </Panel>
    )
  } else if (query.isError || !product) body = <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  else {
    body = (
      <ProductDetail
        product={product}
        actions={
          <Link to="/contact" className={buttonClasses('primary')}>
            <Mail aria-hidden />
            {t('site.product.enquire')}
          </Link>
        }
      />
    )
  }

  return (
    <div className="space-y-4">
      {back}
      {body}
    </div>
  )
}
