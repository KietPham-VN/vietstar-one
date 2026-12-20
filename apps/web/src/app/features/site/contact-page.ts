import { ChangeDetectionStrategy, Component, effect, inject } from '@angular/core'
import { hasContact } from '../../core/catalog/catalog'
import { DocumentMeta, PUBLIC_ORIGIN } from '../../core/seo/document-meta'
import { PageHeader } from '../../shared/ui/page-header'
import { EmptyState, ErrorState, LoadingState } from '../../shared/ui/states'
import { ContactActions, ContactDetails } from './catalog-ui'
import { LeadForm } from './lead-form'
import { contactMeta } from './seo'
import { injectResponseStatus, injectSiteContact } from './site-data'

@Component({
  selector: 'vs-contact-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PageHeader, EmptyState, ErrorState, LoadingState, ContactActions, ContactDetails, LeadForm],
  template: `
    <vs-page-header title="Liên hệ" description="Liên hệ Vietstar để được tư vấn, báo giá và hỗ trợ kỹ thuật." />
    @let contact = query.data()?.contact;
    @if (query.isPending()) {
      <vs-loading-state />
    } @else if (query.isError()) {
      <vs-error-state [error]="query.error()" (retry)="query.refetch()" />
    } @else {
      <section class="max-w-2xl overflow-hidden rounded-md border border-border bg-surface">
        @if (hasContact(contact)) {
          <div class="space-y-5 px-4 py-4">
            @if (contact.phone || contact.zaloPhone) {
              <vs-contact-actions [contact]="contact" />
            }
            <vs-contact-details [contact]="contact" />
          </div>
        } @else {
          <vs-empty-state title="Thông tin liên hệ đang được cập nhật." />
        }
      </section>
    }
    <section aria-labelledby="contact-lead-title" class="mt-6 max-w-2xl space-y-4 rounded-md border border-border bg-surface px-4 py-4">
      <div class="space-y-1">
        <h2 id="contact-lead-title" class="text-headline-sm text-foreground">Để lại số điện thoại</h2>
        <p class="text-body-md text-muted">Vietstar sẽ gọi điện hoặc nhắn Zalo cho bạn để tư vấn.</p>
      </div>
      <vs-lead-form placement="contact" labelledBy="contact-lead-title" />
    </section>
  `,
})
export class ContactPage {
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
