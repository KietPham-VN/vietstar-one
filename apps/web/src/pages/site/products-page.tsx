import type { JSX } from 'react'
import { useInfiniteQuery } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { ProductCategory, ProductCondition } from '@vietstar/api-client/catalog'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { Button, buttonClasses, FilterToolbar, Label, NativeSelect, PageHeader, Panel, SearchInput } from '@vietstar/ui'
import { Search, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { ProductCard, ProductGridSkeleton } from '../../components/catalog/product-card'
import { useDocumentMeta } from '../../lib/document-meta'
import { useSiteName } from './site-meta'
import { EmptyState, QueryState } from '../../components/states'
import {
  CATEGORY_CODES,
  CATEGORY_LIST,
  type CategoryCode,
  CONDITION_CODES,
  CONDITION_LIST,
  type ConditionCode,
} from '../../lib/catalog'

const PAGE_SIZE = 12

export function ProductsPage(): JSX.Element {
  const { t } = useTranslation()
  const { q, category, condition } = useSearch({ from: '/_site/products' })
  const site = useSiteName()
  const heading = category ? t(`catalog.category.${category}`) : t('site.products.title')
  useDocumentMeta({
    title: `${heading} | ${site}`,
    description: t('site.meta.productsDescription', { site }),
    // Searches are not indexed; a category is its own page.
    canonicalPath: q || condition ? null : category ? `/products?category=${category}` : '/products',
  })
  return (
    <>
      <PageHeader title={t('site.products.title')} description={t('site.products.description')} />
      <CatalogFilters key={`${q ?? ''}|${category ?? ''}|${condition ?? ''}`} q={q ?? ''} category={category} condition={condition} />
      <ProductGrid key={`${q ?? ''}|${category ?? ''}|${condition ?? ''}`} q={q} category={category} condition={condition} />
    </>
  )
}

function ProductGrid({ q, category, condition }: { q?: string; category?: CategoryCode; condition?: ConditionCode }) {
  const { t } = useTranslation()
  const products = useInfiniteQuery(
    PublicCatalogService.method.listPublishedProducts,
    {
      pageSize: PAGE_SIZE,
      pageToken: '',
      search: q ?? '',
      category: category ? CATEGORY_CODES[category] : ProductCategory.UNSPECIFIED,
      condition: condition ? CONDITION_CODES[condition] : ProductCondition.UNSPECIFIED,
    },
    { pageParamKey: 'pageToken', getNextPageParam: (last) => last.nextPageToken || undefined },
  )
  const items = products.data?.pages.flatMap((page) => page.products) ?? []
  const filtered = Boolean(q || category || condition)

  return (
    <QueryState query={products} loading={<ProductGridSkeleton />}>
      {items.length === 0 ? (
        <Panel>
          {filtered ? (
            <EmptyState
              title={t('site.products.empty')}
              description={t('site.products.emptyHint')}
              action={
                <Link to="/products" className={buttonClasses('secondary', 'sm')}>
                  <X aria-hidden />
                  {t('common.clear')}
                </Link>
              }
            />
          ) : (
            <EmptyState
              title={t('site.home.emptyCatalog')}
              action={
                <Link to="/contact" className={buttonClasses('secondary', 'sm')}>
                  {t('site.home.contact')}
                </Link>
              }
            />
          )}
        </Panel>
      ) : (
        <div className="space-y-6">
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {items.map((product) => (
              <ProductCard key={product.id} product={product} />
            ))}
          </ul>
          {products.hasNextPage ? (
            <div className="flex justify-center">
              <Button variant="secondary" loading={products.isFetchingNextPage} onClick={() => void products.fetchNextPage()}>
                {t('site.products.loadMore')}
              </Button>
            </div>
          ) : (
            <p className="text-center text-body-sm text-muted tabular-nums">{t('site.products.resultCount', { count: items.length })}</p>
          )}
        </div>
      )}
    </QueryState>
  )
}

function CatalogFilters({ q, category, condition }: { q: string; category?: CategoryCode; condition?: ConditionCode }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const form = useForm({
    defaultValues: { q, category: category ?? '', condition: condition ?? '' },
    onSubmit: async ({ value }) => {
      await navigate({
        to: '/products',
        search: {
          q: value.q.trim() || undefined,
          category: (value.category || undefined) as CategoryCode | undefined,
          condition: (value.condition || undefined) as ConditionCode | undefined,
        },
      })
    },
  })

  return (
    <form
      role="search"
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit()
      }}
    >
      <FilterToolbar>
        <form.Field name="q">
          {(field) => (
            <SearchInput
              id="catalog-search"
              label={t('site.products.searchLabel')}
              maxLength={100}
              value={field.state.value}
              onChange={(e) => field.handleChange(e.target.value)}
            />
          )}
        </form.Field>
        <form.Field name="category">
          {(field) => (
            <div>
              <Label htmlFor="catalog-category" className="sr-only">
                {t('site.products.categoryFilter')}
              </Label>
              <NativeSelect
                id="catalog-category"
                className="w-52"
                value={field.state.value}
                onChange={(e) => {
                  field.handleChange(e.target.value)
                  void form.handleSubmit()
                }}
              >
                <option value="">{t('site.products.allCategories')}</option>
                {CATEGORY_LIST.map((code) => (
                  <option key={code} value={code}>
                    {t(`catalog.category.${code}`)}
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}
        </form.Field>
        <form.Field name="condition">
          {(field) => (
            <div>
              <Label htmlFor="catalog-condition" className="sr-only">
                {t('site.products.conditionFilter')}
              </Label>
              <NativeSelect
                id="catalog-condition"
                className="w-44"
                value={field.state.value}
                onChange={(e) => {
                  field.handleChange(e.target.value)
                  void form.handleSubmit()
                }}
              >
                <option value="">{t('site.products.allConditions')}</option>
                {CONDITION_LIST.map((code) => (
                  <option key={code} value={code}>
                    {t(`catalog.condition.${code}`)}
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}
        </form.Field>
        <Button type="submit" variant="secondary">
          <Search aria-hidden />
          {t('common.search')}
        </Button>
        {(q || category || condition) && (
          <Link to="/products" search={{}} className={buttonClasses('ghost')}>
            <X aria-hidden />
            {t('common.clear')}
          </Link>
        )}
      </FilterToolbar>
    </form>
  )
}
