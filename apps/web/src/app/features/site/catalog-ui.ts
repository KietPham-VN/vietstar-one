import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core'
import { RouterLink } from '@angular/router'
import {
  LucideChevronLeft,
  LucideChevronRight,
  LucideClock,
  LucideExpand,
  LucideImageOff,
  LucideMail,
  LucideMapPin,
  LucideMessageCircle,
  LucidePhone,
} from '@lucide/angular'
import type { Product, ProductSummary, SiteContact } from '@vietstar/api-client/catalog'
import { categoryLabel, conditionLabel, formatPrice, imageSrcSet, paragraphs, telHref, zaloHref } from '../../core/catalog/catalog'

/** Placeholder for a product without photographs. */
@Component({
  selector: 'vs-no-photo',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideImageOff],
  host: { class: 'flex flex-col items-center justify-center gap-2 rounded-md border border-border bg-surface-subtle text-muted' },
  template: `<svg lucideImageOff class="size-6" [strokeWidth]="1.75"></svg><span class="text-body-sm">Chưa có ảnh</span>`,
})
export class NoPhoto {}

/** Catalog grid item; the whole card links to the product page. Render inside an `<li>`. */
@Component({
  selector: 'vs-product-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, NoPhoto],
  host: { class: 'block h-full min-w-0' },
  template: `
    @let item = product();
    <a
      [routerLink]="['/products', item.slug]"
      class="group flex h-full flex-col overflow-hidden rounded-md border border-border bg-surface transition-colors duration-100 ease-out hover:border-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      @if (item.cover; as cover) {
        <img
          [src]="cover.thumbnailUrl"
          [attr.srcset]="srcSet()"
          sizes="(min-width: 1024px) 18rem, (min-width: 640px) 50vw, 100vw"
          alt=""
          [attr.loading]="eager() ? 'eager' : 'lazy'"
          [attr.fetchpriority]="eager() ? 'high' : null"
          decoding="async"
          [width]="cover.width"
          [height]="cover.height"
          class="aspect-4/3 w-full border-b border-border bg-surface-subtle object-cover"
        />
      } @else {
        <vs-no-photo class="aspect-4/3 rounded-none border-0 border-b" />
      }
      <span class="flex flex-1 flex-col gap-1 p-3">
        <span class="text-label-sm text-muted uppercase">{{ category() }} · {{ condition() }}</span>
        <span class="text-headline-sm text-foreground group-hover:text-primary group-hover:underline">{{ item.name }}</span>
        @if (brandModel()) {
          <span class="text-body-sm text-muted">{{ brandModel() }}</span>
        }
        <span class="mt-auto pt-2 text-label-lg text-foreground tabular-nums">{{ price() }}</span>
        <span class="pt-2 text-label-lg text-primary">Xem chi tiết</span>
      </span>
    </a>
  `,
})
export class ProductCard {
  readonly product = input.required<ProductSummary>()
  /** For the cards a page shows first: the photo loads at once and ahead of the others, instead of when it scrolls into view. */
  readonly eager = input(false)
  protected readonly brandModel = computed(() => [this.product().brand, this.product().model].filter(Boolean).join(' · '))
  protected readonly category = computed(() => categoryLabel(this.product().category))
  protected readonly condition = computed(() => conditionLabel(this.product().condition))
  protected readonly price = computed(() => formatPrice(this.product().priceVnd))
  protected readonly srcSet = computed(() => {
    const cover = this.product().cover
    return cover ? imageSrcSet(cover) : null
  })
}

/** Placeholder grid in the shape of product cards while a list loads. */
@Component({
  selector: 'vs-product-grid-skeleton',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'status', 'aria-live': 'polite', class: 'block' },
  template: `
    <span class="sr-only">Đang tải…</span>
    <ul aria-hidden="true" class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      @for (item of items(); track $index) {
        <li class="overflow-hidden rounded-md border border-border bg-surface">
          <div class="vs-skeleton aspect-4/3 w-full rounded-none"></div>
          <div class="space-y-2 p-3">
            <div class="vs-skeleton h-3 w-1/2"></div>
            <div class="vs-skeleton h-5 w-4/5"></div>
            <div class="vs-skeleton h-4 w-1/3"></div>
          </div>
        </li>
      }
    </ul>
  `,
})
export class ProductGridSkeleton {
  readonly count = input(8)
  protected readonly items = computed(() => Array.from({ length: this.count() }))
}

/** Call and Zalo actions from the contact details staff entered; without a number, a link to the contact page. */
@Component({
  selector: 'vs-contact-actions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, LucidePhone, LucideMessageCircle, LucideMail],
  host: { class: 'flex flex-wrap gap-2' },
  template: `
    @if (phone()) {
      <a [href]="telHref(phone())" class="vs-button vs-button-primary" [class.flex-1]="stretch()">
        <svg lucidePhone></svg>
        <span>Gọi <span class="tabular-nums">{{ phone() }}</span></span>
      </a>
    }
    @if (zalo()) {
      <a
        [href]="zaloHref(zalo())"
        target="_blank"
        rel="noopener noreferrer"
        class="vs-button"
        [class.vs-button-secondary]="phone()"
        [class.vs-button-primary]="!phone()"
        [class.flex-1]="stretch()"
      >
        <svg lucideMessageCircle></svg>
        Nhắn Zalo
        <span class="sr-only">(mở trong thẻ mới)</span>
      </a>
    }
    @if (!phone() && !zalo()) {
      <a routerLink="/contact" class="vs-button vs-button-primary" [class.flex-1]="stretch()">
        <svg lucideMail></svg>
        Liên hệ về sản phẩm này
      </a>
    }
  `,
})
export class ContactActions {
  readonly contact = input<SiteContact>()
  readonly stretch = input(false)
  protected readonly phone = computed(() => this.contact()?.phone ?? '')
  protected readonly zalo = computed(() => this.contact()?.zaloPhone ?? '')
  protected readonly telHref = telHref
  protected readonly zaloHref = zaloHref
}

/** Contact details entered by staff; fields left empty are not shown. */
@Component({
  selector: 'vs-contact-details',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucidePhone, LucideMessageCircle, LucideMail, LucideMapPin, LucideClock],
  host: { class: 'block space-y-4' },
  template: `
    @let c = contact();
    @if (c.companyName) {
      <p class="text-headline-sm text-foreground">{{ c.companyName }}</p>
    }
    <dl class="space-y-3">
      @if (c.phone) {
        <div class="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-3">
          <dt class="col-span-2 flex items-center gap-3 text-label-sm text-muted uppercase">
            <svg lucidePhone class="size-4" [strokeWidth]="1.75"></svg>Điện thoại
          </dt>
          <dd class="col-start-2 text-body-md text-foreground">
            <a [href]="telHref(c.phone)" class="text-primary underline-offset-2 hover:underline tabular-nums">{{ c.phone }}</a>
          </dd>
        </div>
      }
      @if (c.zaloPhone) {
        <div class="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-3">
          <dt class="col-span-2 flex items-center gap-3 text-label-sm text-muted uppercase">
            <svg lucideMessageCircle class="size-4" [strokeWidth]="1.75"></svg>Zalo
          </dt>
          <dd class="col-start-2 text-body-md text-foreground">
            <a
              [href]="zaloHref(c.zaloPhone)"
              target="_blank"
              rel="noopener noreferrer"
              class="text-primary underline-offset-2 hover:underline tabular-nums"
              >{{ c.zaloPhone }}<span class="sr-only"> (mở trong thẻ mới)</span></a
            >
          </dd>
        </div>
      }
      @if (c.email) {
        <div class="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-3">
          <dt class="col-span-2 flex items-center gap-3 text-label-sm text-muted uppercase">
            <svg lucideMail class="size-4" [strokeWidth]="1.75"></svg>Email
          </dt>
          <dd class="col-start-2 text-body-md text-foreground">
            <a [href]="'mailto:' + c.email" class="break-all text-primary underline-offset-2 hover:underline">{{ c.email }}</a>
          </dd>
        </div>
      }
      @if (c.address) {
        <div class="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-3">
          <dt class="col-span-2 flex items-center gap-3 text-label-sm text-muted uppercase">
            <svg lucideMapPin class="size-4" [strokeWidth]="1.75"></svg>Địa chỉ
          </dt>
          <dd class="col-start-2 text-body-md whitespace-pre-line text-foreground">{{ c.address }}</dd>
        </div>
      }
      @if (c.businessHours) {
        <div class="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-3">
          <dt class="col-span-2 flex items-center gap-3 text-label-sm text-muted uppercase">
            <svg lucideClock class="size-4" [strokeWidth]="1.75"></svg>Giờ làm việc
          </dt>
          <dd class="col-start-2 text-body-md whitespace-pre-line text-foreground">{{ c.businessHours }}</dd>
        </div>
      }
    </dl>
    @if (c.mapUrl) {
      <a [href]="c.mapUrl" target="_blank" rel="noopener noreferrer" class="vs-button vs-button-secondary vs-button-sm"
        ><svg lucideMapPin></svg>Xem bản đồ</a
      >
    }
  `,
})
export class ContactDetails {
  readonly contact = input.required<SiteContact>()
  protected readonly telHref = telHref
  protected readonly zaloHref = zaloHref
}

/**
 * Product page body shared by the public website and the staff preview, so
 * the preview shows exactly what visitors will see. Project actions.
 */
@Component({
  selector: 'vs-product-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NoPhoto, LucideChevronLeft, LucideChevronRight, LucideExpand],
  template: `
    @let p = product();
    <article class="space-y-8">
      <div class="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        @if (current(); as image) {
          <div class="space-y-2">
            <figure class="relative overflow-hidden rounded-md border border-border bg-surface-subtle">
              <img
                [src]="image.displayUrl"
                [attr.srcset]="srcSet(image)"
                sizes="(min-width: 1152px) 40rem, (min-width: 1024px) 58vw, 100vw"
                [alt]="image.altText || p.name"
                [width]="image.width"
                [height]="image.height"
                fetchpriority="high"
                decoding="async"
                class="aspect-4/3 w-full object-contain"
              />
            </figure>
            <div class="flex items-center justify-between gap-2">
              <p aria-live="polite" class="text-body-sm text-muted tabular-nums">
                @if (many()) {
                  Ảnh {{ index() + 1 }} / {{ p.images.length }}
                }
              </p>
              <div class="flex items-center gap-1">
                @if (many()) {
                  <button type="button" class="vs-button vs-button-ghost vs-button-sm" aria-label="Ảnh trước" (click)="show(index() - 1)">
                    <svg lucideChevronLeft></svg>
                  </button>
                  <button type="button" class="vs-button vs-button-ghost vs-button-sm" aria-label="Ảnh sau" (click)="show(index() + 1)">
                    <svg lucideChevronRight></svg>
                  </button>
                }
                <a [href]="image.displayUrl" target="_blank" rel="noopener" class="vs-button vs-button-ghost vs-button-sm">
                  <svg lucideExpand></svg>
                  <span class="hidden sm:inline">Xem ảnh cỡ lớn</span>
                  <span class="sr-only sm:hidden">Xem ảnh cỡ lớn</span>
                  <span class="sr-only"> (mở trong thẻ mới)</span>
                </a>
              </div>
            </div>
            @if (many()) {
              <ul aria-label="Ảnh sản phẩm" class="grid grid-cols-4 gap-2 sm:grid-cols-6">
                @for (thumb of p.images; track thumb.id; let position = $index) {
                  <li>
                    <button
                      type="button"
                      [attr.aria-label]="'Xem ảnh ' + (position + 1)"
                      [attr.aria-pressed]="position === index()"
                      (click)="selected.set(position)"
                      class="block w-full cursor-pointer overflow-hidden rounded-sm border bg-surface-subtle transition-colors duration-100 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      [class]="position === index() ? 'border-primary ring-1 ring-primary' : 'border-border hover:border-border-strong'"
                    >
                      <img [src]="thumb.thumbnailUrl" alt="" loading="lazy" decoding="async" class="aspect-4/3 w-full object-cover" />
                    </button>
                  </li>
                }
              </ul>
            }
          </div>
        } @else {
          <vs-no-photo class="aspect-4/3" />
        }
        <div class="space-y-4">
          <div class="flex flex-wrap gap-2">
            <span class="inline-flex items-center rounded-xs bg-primary-container px-2 py-0.5 text-label-md text-on-primary-container">{{
              category()
            }}</span>
            <span class="inline-flex items-center rounded-xs border border-border px-2 py-0.5 text-label-md text-foreground">{{
              condition()
            }}</span>
          </div>
          <div class="space-y-1">
            @if (headingLevel() === 1) {
              <h1 class="text-headline-lg text-foreground">{{ p.name }}</h1>
            } @else {
              <h2 class="text-headline-lg text-foreground">{{ p.name }}</h2>
            }
            @if (brandModel()) {
              <p class="text-body-md text-muted">{{ brandModel() }}</p>
            }
          </div>
          <div class="rounded-md border border-border bg-surface p-4">
            <p class="text-label-sm text-muted uppercase">Giá tham khảo</p>
            <p class="mt-1 text-headline-md text-foreground tabular-nums">{{ price() }}</p>
          </div>
          @if (p.summary) {
            <p class="text-body-md text-foreground">{{ p.summary }}</p>
          }
          <ng-content />
        </div>
      </div>

      @if (text().length > 0 || p.specifications.length > 0) {
        <div class="grid gap-6 lg:grid-cols-2">
          @if (text().length > 0) {
            <section aria-labelledby="product-description" class="space-y-3">
              <h2 id="product-description" class="text-headline-md text-foreground">Mô tả</h2>
              @for (paragraph of text(); track $index) {
                <p class="text-body-md whitespace-pre-line text-foreground">{{ paragraph }}</p>
              }
            </section>
          }
          @if (p.specifications.length > 0) {
            <section aria-labelledby="product-specifications" class="space-y-3">
              <h2 id="product-specifications" class="text-headline-md text-foreground">Thông số kỹ thuật</h2>
              <dl class="divide-y divide-border rounded-md border border-border bg-surface">
                @for (spec of p.specifications; track $index) {
                  <div class="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-4 px-4 py-2.5">
                    <dt class="text-label-lg text-muted">{{ spec.label }}</dt>
                    <dd class="text-body-md break-words text-foreground">{{ spec.value }}</dd>
                  </div>
                }
              </dl>
            </section>
          }
        </div>
      }
    </article>
  `,
})
export class ProductDetail {
  readonly product = input.required<Product>()
  readonly headingLevel = input<1 | 2>(1)
  protected readonly selected = signal(0)
  protected readonly index = computed(() => Math.min(this.selected(), Math.max(0, this.product().images.length - 1)))
  protected readonly current = computed(() => this.product().images[this.index()])
  protected readonly many = computed(() => this.product().images.length > 1)
  protected readonly brandModel = computed(() => [this.product().brand, this.product().model].filter(Boolean).join(' · '))
  protected readonly category = computed(() => categoryLabel(this.product().category))
  protected readonly condition = computed(() => conditionLabel(this.product().condition))
  protected readonly price = computed(() => formatPrice(this.product().priceVnd))
  protected readonly text = computed(() => paragraphs(this.product().description))
  protected readonly srcSet = imageSrcSet

  protected show(next: number): void {
    const count = this.product().images.length
    this.selected.set((next + count) % count)
  }
}
