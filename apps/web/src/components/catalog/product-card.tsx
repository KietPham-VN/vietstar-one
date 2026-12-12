import { Link } from '@tanstack/react-router'
import type { ProductSummary } from '@vietstar/api-client/catalog'
import { Skeleton } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { categoryLabel, conditionLabel, formatPrice, imageSrcSet } from '../../lib/catalog'
import { NoPhoto } from './product-detail'

/** Catalog grid item; the whole card links to the product page. */
export function ProductCard({ product }: { product: ProductSummary }) {
  const { t, i18n } = useTranslation()
  const brandModel = [product.brand, product.model].filter(Boolean).join(' · ')
  return (
    <li className="min-w-0">
      <Link
        to="/products/$slug"
        params={{ slug: product.slug }}
        className="group flex h-full flex-col overflow-hidden rounded-md border border-border bg-surface transition-colors duration-100 ease-out hover:border-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        {product.cover ? (
          <img
            src={product.cover.thumbnailUrl}
            srcSet={imageSrcSet(product.cover)}
            sizes="(min-width: 1024px) 18rem, (min-width: 640px) 50vw, 100vw"
            alt=""
            loading="lazy"
            decoding="async"
            width={product.cover.width}
            height={product.cover.height}
            className="aspect-4/3 w-full border-b border-border bg-surface-subtle object-cover"
          />
        ) : (
          <NoPhoto className="aspect-4/3 rounded-none border-0 border-b" />
        )}
        <span className="flex flex-1 flex-col gap-1 p-3">
          <span className="text-label-sm text-muted uppercase">
            {categoryLabel(product.category, t)} · {conditionLabel(product.condition, t)}
          </span>
          <span className="text-headline-sm text-foreground group-hover:text-primary group-hover:underline">{product.name}</span>
          {brandModel && <span className="text-body-sm text-muted">{brandModel}</span>}
          <span className="mt-auto pt-2 text-label-lg text-foreground tabular-nums">{formatPrice(product.priceVnd, i18n.language, t)}</span>
        </span>
      </Link>
    </li>
  )
}

/** Placeholder grid in the shape of product cards while a list loads. */
export function ProductGridSkeleton({ count = 8, className }: { count?: number; className?: string }) {
  const { t } = useTranslation()
  return (
    <div role="status" aria-live="polite" className={className}>
      <span className="sr-only">{t('common.loading')}</span>
      <ul aria-hidden className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: count }, (_, index) => (
          <li key={index} className="overflow-hidden rounded-md border border-border bg-surface">
            <Skeleton className="aspect-4/3 w-full rounded-none" />
            <div className="space-y-2 p-3">
              <Skeleton className="h-3 w-1/2" />
              <Skeleton className="h-5 w-4/5" />
              <Skeleton className="h-4 w-1/3" />
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
