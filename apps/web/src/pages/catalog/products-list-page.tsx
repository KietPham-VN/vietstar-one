import type { JSX } from 'react'
import { useInfiniteQuery } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { ProductCategory, type ProductSummary, ProductStatus } from '@vietstar/api-client/catalog'
import { ProductService } from '@vietstar/api-client/catalog/products'
import {
  type AppColumns,
  Badge,
  Button,
  buttonClasses,
  Code,
  CursorPagination,
  createAppColumnHelper,
  DataTable,
  EmptyState,
  FilterToolbar,
  Label,
  NativeSelect,
  PageHeader,
  SearchInput,
} from '@vietstar/ui'
import { ImageOff, Plus, Search, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useCan } from '../../auth/current-user-context'
import { ProductStatusBadge } from '../../components/catalog/product-status'
import { DateTime } from '../../components/identity-labels'
import { QueryState } from '../../components/states'
import {
  CATEGORY_CODES,
  CATEGORY_LIST,
  type CategoryCode,
  categoryLabel,
  formatPrice,
  STATUS_CODES,
  STATUS_LIST,
  type StatusCode,
} from '../../lib/catalog'
import { P } from '../../lib/permissions'

const helper = createAppColumnHelper<ProductSummary>()
const PAGE_SIZES = [10, 25, 50] as const
const NO_PRODUCTS: ProductSummary[] = []

export function ProductsListPage(): JSX.Element {
  const { t } = useTranslation()
  const can = useCan()
  const { q, status, category } = useSearch({ from: '/_app/admin/products' })
  const [pageSize, setPageSize] = useState<number>(25)
  return (
    <>
      <PageHeader
        title={t('catalog.list.title')}
        description={t('catalog.list.description')}
        actions={
          can(P.productsCreate) && (
            <Link to="/admin/products/new" className={buttonClasses('primary')}>
              <Plus aria-hidden />
              {t('catalog.list.new')}
            </Link>
          )
        }
      />
      <ProductsTable
        key={`${q ?? ''}|${status ?? ''}|${category ?? ''}|${pageSize}`}
        q={q}
        status={status}
        category={category}
        pageSize={pageSize}
        onPageSizeChange={setPageSize}
      />
    </>
  )
}

function ProductsTable({
  q,
  status,
  category,
  pageSize,
  onPageSizeChange,
}: {
  q?: string
  status?: StatusCode
  category?: CategoryCode
  pageSize: number
  onPageSizeChange: (size: number) => void
}) {
  const { t, i18n } = useTranslation()
  const [pageIndex, setPageIndex] = useState(0)
  const products = useInfiniteQuery(
    ProductService.method.listProducts,
    {
      pageSize,
      pageToken: '',
      search: q ?? '',
      status: status ? STATUS_CODES[status] : ProductStatus.UNSPECIFIED,
      category: category ? CATEGORY_CODES[category] : ProductCategory.UNSPECIFIED,
    },
    { pageParamKey: 'pageToken', getNextPageParam: (last) => last.nextPageToken || undefined },
  )
  const pages = products.data?.pages ?? []
  const rows = pages[pageIndex]?.products ?? NO_PRODUCTS
  const hasNext = pageIndex < pages.length - 1 || Boolean(products.hasNextPage)
  const filtered = Boolean(q || status || category)

  async function next() {
    if (pageIndex >= pages.length - 1) await products.fetchNextPage()
    setPageIndex((index) => index + 1)
  }

  const columns: AppColumns<ProductSummary> = useMemo(
    () =>
      helper.columns([
        helper.display({
          id: 'product',
          header: () => t('catalog.list.product'),
          cell: (info) => {
            const product = info.row.original
            return (
              <div className="flex items-center gap-3">
                {product.cover ? (
                  <img src={product.cover.thumbnailUrl} alt="" className="size-9 shrink-0 rounded-xs border border-border object-cover" />
                ) : (
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-xs border border-border bg-surface-subtle text-faint">
                    <ImageOff aria-hidden className="size-4" strokeWidth={1.75} />
                  </span>
                )}
                <div className="min-w-0">
                  <Link
                    to="/admin/products/$productId"
                    params={{ productId: product.id }}
                    className="block truncate text-label-lg text-foreground hover:text-primary hover:underline"
                  >
                    {product.name}
                  </Link>
                  <Code className="text-muted">{product.slug}</Code>
                </div>
              </div>
            )
          },
        }),
        helper.display({ id: 'category', header: () => t('catalog.fields.category'), cell: (info) => categoryLabel(info.row.original.category, t) }),
        helper.display({ id: 'status', header: () => t('catalog.fields.status'), cell: (info) => <ProductStatusBadge status={info.row.original.status} /> }),
        helper.display({
          id: 'price',
          header: () => t('catalog.fields.price'),
          cell: (info) => <span className="tabular-nums">{formatPrice(info.row.original.priceVnd, i18n.language, t)}</span>,
        }),
        helper.display({
          id: 'photos',
          header: () => t('catalog.list.photos'),
          cell: (info) => <Badge tone={info.row.original.imageCount > 0 ? 'neutral' : 'warning'}>{info.row.original.imageCount}</Badge>,
        }),
        helper.display({ id: 'updated', header: () => t('fields.updatedAt'), cell: (info) => <DateTime value={info.row.original.updatedAt} /> }),
      ]),
    [t, i18n.language],
  )

  return (
    <>
      <ProductFilters
        key={`${q ?? ''}|${status ?? ''}|${category ?? ''}`}
        q={q ?? ''}
        status={status}
        category={category}
        summary={products.data ? t('catalog.list.resultCount', { count: rows.length }) : undefined}
      />
      <QueryState query={products} skeleton={{ columns: 6 }}>
        <DataTable
          label={t('catalog.list.title')}
          columns={columns}
          data={rows}
          getRowId={(row) => row.id}
          empty={<EmptyState title={filtered ? t('catalog.list.emptyFiltered') : t('catalog.list.empty')} />}
          footer={
            (pageIndex > 0 || hasNext || rows.length > 0) && (
              <CursorPagination
                page={pageIndex + 1}
                hasPrevious={pageIndex > 0}
                hasNext={hasNext}
                busy={products.isFetchingNextPage}
                onPrevious={() => setPageIndex((index) => Math.max(0, index - 1))}
                onNext={() => void next()}
                pageSize={pageSize}
                pageSizeOptions={PAGE_SIZES}
                onPageSizeChange={onPageSizeChange}
                labels={{
                  page: t('ui.pagination.page'),
                  previous: t('ui.pagination.previous'),
                  next: t('ui.pagination.next'),
                  rowsPerPage: t('ui.pagination.rowsPerPage'),
                }}
              />
            )
          }
        />
      </QueryState>
    </>
  )
}

function ProductFilters({ q, status, category, summary }: { q: string; status?: StatusCode; category?: CategoryCode; summary?: string }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const form = useForm({
    defaultValues: { q, status: status ?? '', category: category ?? '' },
    onSubmit: async ({ value }) => {
      await navigate({
        to: '/admin/products',
        search: {
          q: value.q.trim() || undefined,
          status: (value.status || undefined) as StatusCode | undefined,
          category: (value.category || undefined) as CategoryCode | undefined,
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
      <FilterToolbar summary={summary}>
        <form.Field name="q">
          {(field) => (
            <SearchInput
              id="products-search"
              label={t('catalog.list.searchLabel')}
              maxLength={100}
              value={field.state.value}
              onChange={(e) => field.handleChange(e.target.value)}
            />
          )}
        </form.Field>
        <form.Field name="status">
          {(field) => (
            <div>
              <Label htmlFor="products-status" className="sr-only">
                {t('catalog.list.statusFilter')}
              </Label>
              <NativeSelect
                id="products-status"
                className="w-44"
                value={field.state.value}
                onChange={(e) => {
                  field.handleChange(e.target.value)
                  void form.handleSubmit()
                }}
              >
                <option value="">
                  {t('catalog.fields.status')}: {t('common.all')}
                </option>
                {STATUS_LIST.map((code) => (
                  <option key={code} value={code}>
                    {t(`catalog.status.${code}`)}
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}
        </form.Field>
        <form.Field name="category">
          {(field) => (
            <div>
              <Label htmlFor="products-category" className="sr-only">
                {t('catalog.list.categoryFilter')}
              </Label>
              <NativeSelect
                id="products-category"
                className="w-52"
                value={field.state.value}
                onChange={(e) => {
                  field.handleChange(e.target.value)
                  void form.handleSubmit()
                }}
              >
                <option value="">
                  {t('catalog.fields.category')}: {t('common.all')}
                </option>
                {CATEGORY_LIST.map((code) => (
                  <option key={code} value={code}>
                    {t(`catalog.category.${code}`)}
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
        {(q || status || category) && (
          <Link to="/admin/products" search={{}} className={buttonClasses('ghost')}>
            <X aria-hidden />
            {t('common.clear')}
          </Link>
        )}
      </FilterToolbar>
    </form>
  )
}
