import { CATEGORY_LABELS, CONDITION_LABELS } from '../../lib/catalog-labels'
import type { JSX } from 'react'
import { useInfiniteQuery } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { ProductCategory, ProductCondition } from '@vietstar/api-client/catalog'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { Button, buttonClasses, EmptyState, FilterSelect, FilterToolbar, PageHeader, Panel, SearchInput } from '@vietstar/ui'
import { Search, X } from 'lucide-react'
import { ProductCard, ProductGridSkeleton } from '../../components/catalog/product-card'
import { useDocumentMeta } from '../../lib/document-meta'
import { useSiteName } from './site-meta'
import { QueryState } from '../../components/states'
import { CATEGORY_CODES, CATEGORY_LIST, type CategoryCode, CONDITION_CODES, CONDITION_LIST, type ConditionCode } from '../../lib/catalog'

const PAGE_SIZE = 12

export function ProductsPage(): JSX.Element {
  const { q, category, condition } = useSearch({ from: '/_site/products' })
  const site = useSiteName()
  const heading = category ? CATEGORY_LABELS[category] : 'Danh mục sản phẩm'
  useDocumentMeta({
    title: `${heading} | ${site}`,
    description: `Thiết bị và phụ kiện pha chế cà phê tại ${site}: hình ảnh, thông số, tình trạng và giá.`,
    // Searches are not indexed; a category is its own page.
    canonicalPath: q || condition ? null : category ? `/products?category=${category}` : '/products',
  })
  // Remount the filters and the grid on every filter change so the form and
  // the "load more" pages start over. Sibling keys must differ: with equal
  // keys React keeps only one old element per key, never removes the other,
  // and stale filter bars pile up (issue #1).
  const filterKey = `${q ?? ''}|${category ?? ''}|${condition ?? ''}`
  return (
    <>
      <PageHeader title="Danh mục sản phẩm" description="Thiết bị và phụ kiện pha chế cà phê đang được Vietstar phân phối." />
      <CatalogFilters key={`filters:${filterKey}`} q={q ?? ''} category={category} condition={condition} />
      <ProductGrid key={`grid:${filterKey}`} q={q} category={category} condition={condition} />
    </>
  )
}

function ProductGrid({ q, category, condition }: { q?: string; category?: CategoryCode; condition?: ConditionCode }) {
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
              title="Không có sản phẩm phù hợp"
              description="Thử bỏ bớt bộ lọc hoặc tìm với từ khóa khác."
              action={
                <Link to="/products" className={buttonClasses('secondary', 'sm')}>
                  <X aria-hidden />
                  Xóa bộ lọc
                </Link>
              }
            />
          ) : (
            <EmptyState
              title="Danh mục đang được cập nhật. Vui lòng liên hệ để được tư vấn thiết bị phù hợp."
              action={
                <Link to="/contact" className={buttonClasses('secondary', 'sm')}>
                  Liên hệ tư vấn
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
                Xem thêm sản phẩm
              </Button>
            </div>
          ) : (
            <p className="text-center text-body-sm text-muted tabular-nums">{`${items.length} sản phẩm`}</p>
          )}
        </div>
      )}
    </QueryState>
  )
}

function CatalogFilters({ q, category, condition }: { q: string; category?: CategoryCode; condition?: ConditionCode }) {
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
              label="Tìm theo tên, thương hiệu hoặc model"
              maxLength={100}
              value={field.state.value}
              onChange={(e) => field.handleChange(e.target.value)}
            />
          )}
        </form.Field>
        <form.Field name="category">
          {(field) => (
            <FilterSelect
              id="catalog-category"
              label="Nhóm sản phẩm"
              allLabel="Tất cả nhóm"
              options={CATEGORY_LIST.map((code) => ({ value: code, label: CATEGORY_LABELS[code] }))}
              className="w-52"
              value={field.state.value}
              onChange={(value) => {
                field.handleChange(value)
                void form.handleSubmit()
              }}
            />
          )}
        </form.Field>
        <form.Field name="condition">
          {(field) => (
            <FilterSelect
              id="catalog-condition"
              label="Tình trạng"
              allLabel="Mọi tình trạng"
              options={CONDITION_LIST.map((code) => ({ value: code, label: CONDITION_LABELS[code] }))}
              className="w-44"
              value={field.state.value}
              onChange={(value) => {
                field.handleChange(value)
                void form.handleSubmit()
              }}
            />
          )}
        </form.Field>
        <Button type="submit" variant="secondary">
          <Search aria-hidden />
          Tìm kiếm
        </Button>
        {(q || category || condition) && (
          <Link to="/products" search={{}} className={buttonClasses('ghost')}>
            <X aria-hidden />
            Xóa bộ lọc
          </Link>
        )}
      </FilterToolbar>
    </form>
  )
}
