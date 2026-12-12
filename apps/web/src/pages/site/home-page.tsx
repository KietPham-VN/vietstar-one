import type { JSX } from 'react'
import { useQuery } from '@connectrpc/connect-query'
import { Link } from '@tanstack/react-router'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { buttonClasses, Panel, PanelBody, PanelHeader } from '@vietstar/ui'
import { ArrowRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { ContactDetails } from '../../components/catalog/contact-details'
import { ContactActions } from '../../components/catalog/contact-actions'
import { ProductCard, ProductGridSkeleton } from '../../components/catalog/product-card'
import { EmptyState, QueryState } from '../../components/states'
import { CATEGORY_LIST, hasContact } from '../../lib/catalog'
import { useDocumentMeta } from '../../lib/document-meta'
import { SITE_CONTACT_STALE_MS } from './site-layout'
import { useSiteName } from './site-meta'

const LATEST_COUNT = 8

/** Website home: a short factual introduction, categories, the latest published products and contact details. */
export function HomePage(): JSX.Element {
  const { t } = useTranslation()
  const latest = useQuery(PublicCatalogService.method.listPublishedProducts, { pageSize: LATEST_COUNT })
  const contact = useQuery(PublicCatalogService.method.getSiteContact, {}, { staleTime: SITE_CONTACT_STALE_MS }).data?.contact
  const products = latest.data?.products ?? []
  const site = useSiteName()
  const cover = products.find((product) => product.cover)?.cover
  useDocumentMeta({
    title: t('site.meta.homeTitle', { site }),
    description: t('site.meta.homeDescription', { site }),
    canonicalPath: '/',
    image: cover?.displayUrl,
  })

  return (
    <div className="space-y-10">
      <section aria-labelledby="home-title" className="max-w-3xl space-y-3">
        <h1 id="home-title" className="text-headline-lg text-foreground">
          {t('site.home.title')}
        </h1>
        <p className="text-body-md text-muted">{t('site.home.intro')}</p>
        <div className="flex flex-wrap gap-2 pt-1">
          <Link to="/products" className={buttonClasses('primary')}>
            {t('site.home.browse')}
            <ArrowRight aria-hidden />
          </Link>
          <Link to="/contact" className={buttonClasses('secondary')}>
            {t('site.home.contact')}
          </Link>
        </div>
        {(contact?.phone || contact?.zaloPhone) && <ContactActions contact={contact} className="pt-1" />}
      </section>

      <section aria-labelledby="home-categories" className="space-y-3">
        <h2 id="home-categories" className="text-headline-md text-foreground">
          {t('site.home.categoriesTitle')}
        </h2>
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {CATEGORY_LIST.map((category) => (
            <li key={category}>
              <Link
                to="/products"
                search={{ category }}
                className="flex items-center justify-between gap-3 rounded-md border border-border bg-surface px-4 py-3 text-label-lg text-foreground transition-colors duration-100 ease-out hover:border-border-strong hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                {t(`catalog.category.${category}`)}
                <ArrowRight aria-hidden className="size-4 text-faint" />
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="home-latest" className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="home-latest" className="text-headline-md text-foreground">
            {t('site.home.latestTitle')}
          </h2>
          {products.length > 0 && (
            <Link to="/products" className="text-label-lg text-primary underline-offset-2 hover:underline">
              {t('site.home.viewAll')}
            </Link>
          )}
        </div>
        <QueryState query={latest} loading={<ProductGridSkeleton count={4} />}>
          {products.length === 0 ? (
            <Panel>
              <EmptyState title={t('site.home.emptyCatalog')} />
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
          <PanelHeader title={t('site.home.contactTitle')} />
          <PanelBody>
            <ContactDetails contact={contact} />
          </PanelBody>
        </Panel>
      )}
    </div>
  )
}
