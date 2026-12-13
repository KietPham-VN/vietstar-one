import type { Product, ProductImage } from '@vietstar/api-client/catalog'
import { Badge, buttonClasses, cn } from '@vietstar/ui'
import { ChevronLeft, ChevronRight, Expand, ImageOff } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { categoryLabel, conditionLabel, formatPrice, imageSrcSet, paragraphs } from '../../lib/catalog'

/**
 * Product page body shared by the public website and the staff preview, so
 * the preview shows exactly what visitors will see.
 */
export function ProductDetail({ product, headingLevel = 1, actions }: { product: Product; headingLevel?: 1 | 2; actions?: ReactNode }) {
  const Heading = headingLevel === 1 ? 'h1' : 'h2'
  const brandModel = [product.brand, product.model].filter(Boolean).join(' · ')
  const text = paragraphs(product.description)

  return (
    <article className="space-y-8">
      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Gallery images={product.images} name={product.name} />
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Badge tone="primary">{categoryLabel(product.category)}</Badge>
            <Badge variant="outline">{conditionLabel(product.condition)}</Badge>
          </div>
          <div className="space-y-1">
            <Heading className="text-headline-lg text-foreground">{product.name}</Heading>
            {brandModel && <p className="text-body-md text-muted">{brandModel}</p>}
          </div>
          <div className="rounded-md border border-border bg-surface p-4">
            <p className="text-label-sm text-muted uppercase">Giá tham khảo</p>
            <p className="mt-1 text-headline-md text-foreground tabular-nums">{formatPrice(product.priceVnd)}</p>
          </div>
          {product.summary && <p className="text-body-md text-foreground">{product.summary}</p>}
          {actions}
        </div>
      </div>

      {(text.length > 0 || product.specifications.length > 0) && (
        <div className="grid gap-6 lg:grid-cols-2">
          {text.length > 0 && (
            <section aria-labelledby="product-description" className="space-y-3">
              <h2 id="product-description" className="text-headline-md text-foreground">
                Mô tả
              </h2>
              {text.map((paragraph, index) => (
                <p key={index} className="text-body-md whitespace-pre-line text-foreground">
                  {paragraph}
                </p>
              ))}
            </section>
          )}
          {product.specifications.length > 0 && (
            <section aria-labelledby="product-specifications" className="space-y-3">
              <h2 id="product-specifications" className="text-headline-md text-foreground">
                Thông số kỹ thuật
              </h2>
              <dl className="divide-y divide-border rounded-md border border-border bg-surface">
                {product.specifications.map((spec, index) => (
                  <div key={index} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-4 px-4 py-2.5">
                    <dt className="text-label-lg text-muted">{spec.label}</dt>
                    <dd className="text-body-md break-words text-foreground">{spec.value}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
        </div>
      )}
    </article>
  )
}

function Gallery({ images, name }: { images: ProductImage[]; name: string }) {
  const [selected, setSelected] = useState(0)
  if (images.length === 0) return <NoPhoto className="aspect-4/3" />
  const index = Math.min(selected, images.length - 1)
  const current = images[index]
  const many = images.length > 1
  const show = (next: number) => setSelected((next + images.length) % images.length)
  return (
    <div className="space-y-2">
      <figure className="relative overflow-hidden rounded-md border border-border bg-surface-subtle">
        <img
          src={current.displayUrl}
          srcSet={imageSrcSet(current)}
          sizes="(min-width: 1152px) 40rem, (min-width: 1024px) 58vw, 100vw"
          alt={current.altText || name}
          width={current.width}
          height={current.height}
          decoding="async"
          className="aspect-4/3 w-full object-contain"
        />
      </figure>
      <div className="flex items-center justify-between gap-2">
        <p aria-live="polite" className="text-body-sm text-muted tabular-nums">
          {many ? `Ảnh ${index + 1} / ${images.length}` : null}
        </p>
        <div className="flex items-center gap-1">
          {many && (
            <>
              <button type="button" onClick={() => show(index - 1)} className={buttonClasses('ghost', 'sm')} aria-label="Ảnh trước">
                <ChevronLeft aria-hidden />
              </button>
              <button type="button" onClick={() => show(index + 1)} className={buttonClasses('ghost', 'sm')} aria-label="Ảnh sau">
                <ChevronRight aria-hidden />
              </button>
            </>
          )}
          <a href={current.displayUrl} target="_blank" rel="noopener" className={buttonClasses('ghost', 'sm')}>
            <Expand aria-hidden />
            <span className="hidden sm:inline">Xem ảnh cỡ lớn</span>
            <span className="sr-only sm:hidden">Xem ảnh cỡ lớn</span>
            <span className="sr-only"> (mở trong thẻ mới)</span>
          </a>
        </div>
      </div>
      {many && (
        <ul aria-label="Ảnh sản phẩm" className="grid grid-cols-4 gap-2 sm:grid-cols-6">
          {images.map((image, position) => (
            <li key={image.id}>
              <button
                type="button"
                aria-label={`Xem ảnh ${position + 1}`}
                aria-pressed={position === index}
                onClick={() => setSelected(position)}
                className={cn(
                  'block w-full cursor-pointer overflow-hidden rounded-sm border bg-surface-subtle transition-colors duration-100 ease-out',
                  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                  position === index ? 'border-primary ring-1 ring-primary' : 'border-border hover:border-border-strong',
                )}
              >
                <img src={image.thumbnailUrl} alt="" loading="lazy" decoding="async" className="aspect-4/3 w-full object-cover" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function NoPhoto({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-2 rounded-md border border-border bg-surface-subtle text-muted',
        className,
      )}
    >
      <ImageOff aria-hidden className="size-6" strokeWidth={1.75} />
      <span className="text-body-sm">Chưa có ảnh</span>
    </div>
  )
}
