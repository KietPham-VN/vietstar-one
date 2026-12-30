import { ChangeDetectionStrategy, Component, computed, effect, inject, input } from '@angular/core'
import { RouterLink } from '@angular/router'
import { LucideArrowDown } from '@lucide/angular'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { hasContact } from '../../core/catalog/catalog'
import { injectQuery } from '../../core/query/query'
import { optionalString } from '../../core/routing/search-params'
import { DocumentMeta, PUBLIC_ORIGIN } from '../../core/seo/document-meta'
import { PageHeader } from '../../shared/ui/page-header'
import { EmptyState, ErrorState, LoadingState } from '../../shared/ui/states'
import { ContactDetails } from './contact-details'
import { LeadForm } from './lead-form'
import { contactMeta } from './seo'
import { injectResponseStatus, injectSiteContact } from './site-data'

/** What a link of the website may ask about, besides a product. */
const TOPICS: ReadonlyMap<string | undefined, string> = new Map([
  ['takeaway-cart', 'Xe cà phê mang đi'],
  ['vita-coffee', 'Cà phê hạt Vita'],
])

/** The contact details beside the callback form; below 1024 px they stack, with a link straight to the form. */
@Component({
  selector: 'vs-contact-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, LucideArrowDown, PageHeader, EmptyState, ErrorState, LoadingState, ContactDetails, LeadForm],
  template: `
    <vs-page-header title="Liên hệ" description="Liên hệ Vietstar để được tư vấn, báo giá và hỗ trợ kỹ thuật." />
    @let contact = query.data()?.contact;
    <a [routerLink]="[]" queryParamsHandling="preserve" fragment="contact-form" class="vs-button vs-button-secondary mb-4 lg:hidden"
      ><svg lucideArrowDown></svg>Đến biểu mẫu gọi lại</a
    >
    <div class="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <section aria-label="Kênh liên hệ" class="min-w-0 rounded-md border border-border bg-surface">
        @if (query.isPending()) {
          <vs-loading-state />
        } @else if (query.isError()) {
          <vs-error-state [error]="query.error()" (retry)="query.refetch()" />
        } @else if (hasContact(contact)) {
          <vs-contact-details class="p-4" [contact]="contact" />
        } @else {
          <vs-empty-state title="Thông tin liên hệ đang được cập nhật." />
        }
      </section>
      <section
        id="contact-form"
        tabindex="-1"
        aria-labelledby="contact-lead-title"
        class="min-w-0 space-y-4 rounded-md border border-border bg-surface p-4"
      >
        <h2 id="contact-lead-title" class="text-headline-sm text-foreground">Để lại số điện thoại</h2>
        <vs-lead-form placement="contact" labelledBy="contact-lead-title" [topic]="about()" />
      </section>
    </div>
  `,
})
export class ContactPage {
  /** Query parameters, bound by the router: a product's slug, one of `TOPICS`, or the words of a search. */
  readonly product = input<string>()
  readonly topic = input<string>()
  readonly q = input<string>()
  private readonly asked = injectQuery(() => {
    const slug = optionalString(this.product())
    return slug ? { method: PublicCatalogService.method.getPublishedProduct, input: { slug } } : null
  })
  /** The product by the name the catalog gives it: an unknown slug or topic says nothing. */
  protected readonly about = computed(
    () => this.asked.data()?.product?.name ?? TOPICS.get(this.topic()) ?? optionalString(this.q(), 100)?.trim(),
  )
  protected readonly query = injectSiteContact()
  protected readonly hasContact = hasContact

  constructor() {
    const meta = inject(DocumentMeta)
    const origin = inject(PUBLIC_ORIGIN)
    const setStatus = injectResponseStatus()
    effect(() => {
      if (this.query.isPending()) return
      if (this.query.isError()) setStatus(503)
      meta.apply(contactMeta(this.query.data()?.contact, origin))
    })
  }
}
