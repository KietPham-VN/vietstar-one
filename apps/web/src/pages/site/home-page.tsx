import { CATEGORY_LABELS } from '../../lib/catalog-labels'
import type { JSX } from 'react'
import { useQuery } from '@connectrpc/connect-query'
import { Link } from '@tanstack/react-router'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { buttonClasses, EmptyState, Panel, PanelBody, PanelHeader } from '@vietstar/ui'
import { ArrowRight } from 'lucide-react'
import { ContactDetails } from '../../components/catalog/contact-details'
import { ContactActions } from '../../components/catalog/contact-actions'
import { ProductCard, ProductGridSkeleton } from '../../components/catalog/product-card'
import { QueryState } from '../../components/states'
import { CATEGORY_LIST, hasContact } from '../../lib/catalog'
import { useDocumentMeta } from '../../lib/document-meta'
import { useSiteContact } from './use-site-contact'
import { useSiteName } from './site-meta'

const LATEST_COUNT = 8

/** Website home: a short factual introduction, categories, the latest published products and contact details. */
export function HomePage(): JSX.Element {
  const latest = useQuery(PublicCatalogService.method.listPublishedProducts, { pageSize: LATEST_COUNT })
  const contact = useSiteContact().data?.contact
  const products = latest.data?.products ?? []
  const site = useSiteName()
  const cover = products.find((product) => product.cover)?.cover
  useDocumentMeta({
    title: `${site} – Thiết bị pha chế cà phê`,
    description: `${site}: máy pha espresso, máy xay, thiết bị pha thủ công, lọc nước, phụ kiện và linh kiện cho quán cà phê và doanh nghiệp.`,
    canonicalPath: '/',
    image: cover?.displayUrl,
  })

  return (
    <div className="space-y-10">
      <section aria-labelledby="home-title" className="max-w-3xl space-y-3">
        <h1 id="home-title" className="text-headline-lg text-foreground">
          Thiết bị pha chế cà phê cho quán và doanh nghiệp
        </h1>
        <p className="text-body-md text-muted">
          Vietstar cung cấp máy pha espresso, máy xay, thiết bị pha thủ công, hệ thống lọc nước, phụ kiện và linh kiện thay thế. Danh mục dưới đây do nhân viên
          Vietstar cập nhật.
        </p>
        <div className="flex flex-wrap gap-2 pt-1">
          <Link to="/products" className={buttonClasses('primary')}>
            Xem danh mục sản phẩm
            <ArrowRight aria-hidden />
          </Link>
          <Link to="/contact" className={buttonClasses('secondary')}>
            Liên hệ tư vấn
          </Link>
        </div>
        {(contact?.phone || contact?.zaloPhone) && <ContactActions contact={contact} className="pt-1" />}
      </section>

      <section aria-labelledby="home-categories" className="space-y-3">
        <h2 id="home-categories" className="text-headline-md text-foreground">
          Nhóm sản phẩm
        </h2>
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {CATEGORY_LIST.map((category) => (
            <li key={category}>
              <Link
                to="/products"
                search={{ category }}
                className="flex items-center justify-between gap-3 rounded-md border border-border bg-surface px-4 py-3 text-label-lg text-foreground transition-colors duration-100 ease-out hover:border-border-strong hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                {CATEGORY_LABELS[category]}
                <ArrowRight aria-hidden className="size-4 text-faint" />
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="home-latest" className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="home-latest" className="text-headline-md text-foreground">
            Sản phẩm mới cập nhật
          </h2>
          {products.length > 0 && (
            <Link to="/products" className="text-label-lg text-primary underline-offset-2 hover:underline">
              Xem tất cả sản phẩm
            </Link>
          )}
        </div>
        <QueryState query={latest} loading={<ProductGridSkeleton count={4} />}>
          {products.length === 0 ? (
            <Panel>
              <EmptyState title="Danh mục đang được cập nhật. Vui lòng liên hệ để được tư vấn thiết bị phù hợp." />
            </Panel>
          ) : (
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {products.map((product) => (
                <ProductCard key={product.id} product={product} />
              ))}
            </ul>
          )}
        </QueryState>
      </section>

      {hasContact(contact) && (
        <Panel className="max-w-3xl">
          <PanelHeader title="Thông tin liên hệ" />
          <PanelBody>
            <ContactDetails contact={contact} />
          </PanelBody>
        </Panel>
      )}
    </div>
  )
}
