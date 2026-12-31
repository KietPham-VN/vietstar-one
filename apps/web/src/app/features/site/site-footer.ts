import { ChangeDetectionStrategy, Component, inject } from '@angular/core'
import { RouterLink } from '@angular/router'
import { ANALYTICS_ID } from '../../core/analytics/analytics-id'
import { CATEGORY_KEYS, CATEGORY_LABELS } from '../../core/catalog/catalog-codes'
import { telHref, zaloHref } from '../../core/catalog/catalog'
import { injectSiteContact } from './site-data'

/** Storefront footer; business details are only shown when staff have configured them. */
@Component({
  selector: 'vs-site-footer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  host: { class: 'block' },
  styles: `
    a,
    h2 {
      color: var(--on-primary);
    }
    a:focus-visible {
      outline-color: var(--on-primary);
    }
    @media (width < 40rem) {
      a {
        display: inline-flex;
        min-height: var(--size-control);
        align-items: center;
      }
    }
  `,
  template: `
    @let contact = siteContact.data()?.contact;
    <footer class="bg-primary text-on-primary">
      <div class="mx-auto grid max-w-6xl gap-8 px-4 py-10 sm:grid-cols-2 lg:grid-cols-4">
        <div class="space-y-4">
          <p class="text-headline-sm">{{ siteContact.siteName() }}</p>
          <p class="text-body-md">Máy pha espresso, máy xay và thiết bị pha chế cho quán cà phê và doanh nghiệp.</p>
          <a routerLink="/products" class="inline-block text-label-lg underline underline-offset-4">Khám phá danh mục</a>
        </div>
        <!-- On phones the categories are already on the page; "Khám phá danh mục" leads to them. -->
        <div class="space-y-4 max-sm:hidden">
          <h2 class="text-headline-sm">Sản phẩm</h2>
          <ul class="space-y-2 text-body-sm">
            @for (category of categories; track category) {
              <li><a routerLink="/products" [queryParams]="{ category }" class="hover:underline">{{ labels[category] }}</a></li>
            }
          </ul>
        </div>
        <div class="space-y-4">
          <h2 class="text-headline-sm">Tìm hiểu & liên hệ</h2>
          <ul class="space-y-2 text-body-sm">
            <li><a routerLink="/contact" class="hover:underline">Liên hệ tư vấn</a></li>
            <li><a routerLink="/" fragment="solutions" class="hover:underline">Thiết bị cho quầy cà phê</a></li>
            @if (contact?.zaloPhone) {
              <li>
                <a [href]="zaloHref(contact!.zaloPhone)" target="_blank" rel="noopener noreferrer" class="hover:underline"
                  >Chat qua Zalo<span class="sr-only"> (mở trong thẻ mới)</span></a
                >
              </li>
            }
          </ul>
        </div>
        <div class="space-y-4">
          <h2 class="text-headline-sm">Thông tin liên hệ</h2>
          @if (contact; as c) {
            <div class="space-y-3 text-body-sm">
              @if (c.companyName) {
                <p class="text-label-lg">{{ c.companyName }}</p>
              }
              @if (c.phone) {
                <p><a [href]="telHref(c.phone)" class="hover:underline tabular-nums">{{ c.phone }}</a></p>
              }
              @if (c.email) {
                <p><a [href]="'mailto:' + c.email" class="break-all hover:underline">{{ c.email }}</a></p>
              }
              @if (c.address) {
                <p class="whitespace-pre-line">{{ c.address }}</p>
              }
              @if (c.businessHours) {
                <p class="whitespace-pre-line">{{ c.businessHours }}</p>
              }
            </div>
          }
          <a routerLink="/contact" class="inline-block text-body-sm underline underline-offset-4">Xem thông tin liên hệ</a>
        </div>
      </div>
      <div class="mx-auto max-w-6xl border-t border-on-primary/20 px-4 py-4 text-body-sm">
        © {{ year }} {{ siteContact.siteName() }}
        @if (measured) {
          · <a routerLink="/privacy" class="hover:underline">Quyền riêng tư</a>
        }
      </div>
    </footer>
  `,
})
export class SiteFooter {
  protected readonly siteContact = injectSiteContact()
  protected readonly measured = inject(ANALYTICS_ID) !== ''
  protected readonly categories = CATEGORY_KEYS
  protected readonly labels = CATEGORY_LABELS
  protected readonly year = new Date().getFullYear()
  protected readonly telHref = telHref
  protected readonly zaloHref = zaloHref
}
