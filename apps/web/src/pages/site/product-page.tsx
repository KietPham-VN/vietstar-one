import type { JSX } from 'react'
import { Code } from '@connectrpc/connect'
import { useQuery } from '@connectrpc/connect-query'
import { Link, useParams } from '@tanstack/react-router'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { EmptyState, Panel } from '@vietstar/ui'
import { ArrowLeft } from 'lucide-react'
import { ContactActions } from '../../components/catalog/contact-actions'
import { ProductDetail } from '../../components/catalog/product-detail'
import { ErrorState, LoadingState } from '../../components/states'
import { hasCode } from '../../lib/errors'
import { useDocumentMeta } from '../../lib/document-meta'
import { useSiteContact } from './use-site-contact'
import { useSiteName } from './site-meta'

export function ProductPage(): JSX.Element {
  const { slug } = useParams({ from: '/_site/products/$slug' })
  const query = useQuery(PublicCatalogService.method.getPublishedProduct, { slug })
  const product = query.data?.product
  const site = useSiteName()
  const notFound = query.isError && hasCode(query.error, Code.NotFound)
  const identity = product ? [product.brand, product.model].filter(Boolean).join(' ') : ''
  useDocumentMeta(
    product
      ? {
          title: identity && !product.name.includes(identity) ? `${product.name} – ${identity} | ${site}` : `${product.name} | ${site}`,
          description: product.summary || product.name,
          canonicalPath: `/products/${product.slug}`,
          image: product.images[0]?.displayUrl,
        }
      : notFound
        ? {
            title: `${'Không tìm thấy sản phẩm'} | ${site}`,
            description: 'Sản phẩm không tồn tại hoặc đã ngừng hiển thị.',
            canonicalPath: null,
          }
        : null,
  )
  const contact = useSiteContact().data?.contact

  const back = (
    <Link to="/products" className="inline-flex items-center gap-1.5 text-label-lg text-primary underline-offset-2 hover:underline">
      <ArrowLeft aria-hidden className="size-4" />
      Quay lại danh mục
    </Link>
  )

  let body: JSX.Element
  if (query.isPending) body = <LoadingState />
  else if (notFound) {
    body = (
      <Panel>
        <EmptyState
          title={<h1 className="text-headline-md">Không tìm thấy sản phẩm</h1>}
          description="Sản phẩm không tồn tại hoặc đã ngừng hiển thị."
        />
      </Panel>
    )
  } else if (query.isError || !product) body = <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  else {
    body = (
      <>
        <ProductDetail
          product={product}
          actions={
            <div className="space-y-2">
              <p className="text-label-lg text-foreground">Liên hệ để được tư vấn và báo giá</p>
              {/* On phones the same actions sit in the bar at the bottom. */}
              <ContactActions contact={contact} className="hidden sm:flex" />
              {(contact?.phone || contact?.zaloPhone) && (
                <Link to="/contact" className="inline-block text-label-lg text-primary underline-offset-2 hover:underline">
                  Liên hệ về sản phẩm này
                </Link>
              )}
            </div>
          }
        />
        {/* Kept in reach on phones, where the actions above scroll away. */}
        <div
          data-testid="mobile-contact-bar"
          className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface px-4 py-3 sm:hidden"
        >
          <ContactActions contact={contact} stretch />
        </div>
      </>
    )
  }

  return (
    <div className={product ? 'space-y-4 pb-20 sm:pb-0' : 'space-y-4'}>
      {back}
      {body}
    </div>
  )
}
