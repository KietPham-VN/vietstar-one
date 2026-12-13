import type { JSX } from 'react'
import { useInfiniteQuery } from '@connectrpc/connect-query'
import { Link, useSearch } from '@tanstack/react-router'
import { ProductCategory, type ProductSummary, ProductStatus } from '@vietstar/api-client/catalog'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { type AppColumns, Badge, buttonClasses, Code, createAppColumnHelper, DataTable, EmptyState, PageHeader } from '@vietstar/ui'
import { ImageOff, Plus } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CursorFooter } from '../../../components/cursor-footer'
import { useCan } from '../../../auth/current-user-context'
import { ProductStatusBadge } from '../../../components/catalog/product-status'
import { DateTime } from '../../../components/date-time'
import { QueryState } from '../../../components/states'
import { CATEGORY_CODES, type CategoryCode, categoryLabel, formatPrice, STATUS_CODES, type StatusCode } from '../../../lib/catalog'
import { useCursorPages } from '../../../lib/cursor-pages'
import { P } from '../../../lib/permissions'
import { ProductFilters } from './product-filters'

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
  const pages = useCursorPages(products)
  const rows = pages.page?.products ?? NO_PRODUCTS
  const filtered = Boolean(q || status || category)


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
          footer={<CursorFooter pages={pages} rowCount={rows.length} pageSize={pageSize} pageSizeOptions={PAGE_SIZES} onPageSizeChange={onPageSizeChange} />}
        />
      </QueryState>
    </>
  )
}
