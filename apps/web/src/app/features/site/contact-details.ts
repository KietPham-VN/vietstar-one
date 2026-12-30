import { ChangeDetectionStrategy, Component, input } from '@angular/core'
import { LucideClock, LucideMail, LucideMapPin, LucideMessageCircle, LucidePhone } from '@lucide/angular'
import type { SiteContact } from '@vietstar/api-client/catalog'
import { telHref, zaloHref } from '../../core/catalog/catalog'

/**
 * A Vietnamese mobile number in groups (`0901 234 567`, `+84 901 234 567`). A number staff already grouped, or of any
 * other length, is shown as they typed it.
 */
export function formatPhone(phone: string): string {
  const match = /^(0|\+84)(\d{3})(\d{3})(\d{3})$/.exec(phone.trim())
  if (!match) return phone
  const [, prefix = '', first = '', second = '', third = ''] = match
  const head = prefix === '0' ? `0${first}` : `${prefix} ${first}`
  return `${head} ${second} ${third}`
}

/** Contact details entered by staff, each number with its one action; fields left empty are not shown. */
@Component({
  selector: 'vs-contact-details',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucidePhone, LucideMessageCircle, LucideMail, LucideMapPin, LucideClock],
  host: { class: 'block space-y-4' },
  template: `
    @let c = contact();
    @if (c.companyName) {
      <p class="text-headline-sm break-words text-foreground">{{ c.companyName }}</p>
    }
    <dl class="space-y-4">
      @if (c.phone) {
        <div>
          <dt class="flex items-center gap-3 text-label-sm text-muted uppercase"><svg lucidePhone [strokeWidth]="1.75"></svg>Điện thoại</dt>
          <dd class="mt-1 flex flex-wrap items-center justify-between gap-2">
            <span class="text-body-md text-foreground tabular-nums">{{ formatPhone(c.phone) }}</span>
            <a [href]="telHref(c.phone)" class="vs-button vs-button-primary vs-button-sm">Gọi điện</a>
          </dd>
        </div>
      }
      @if (c.zaloPhone) {
        <div>
          <dt class="flex items-center gap-3 text-label-sm text-muted uppercase">
            <svg lucideMessageCircle [strokeWidth]="1.75"></svg>Zalo
          </dt>
          <dd class="mt-1 flex flex-wrap items-center justify-between gap-2">
            <span class="text-body-md text-foreground tabular-nums">{{ formatPhone(c.zaloPhone) }}</span>
            <a
              [href]="zaloHref(c.zaloPhone)"
              target="_blank"
              rel="noopener noreferrer"
              class="vs-button vs-button-sm"
              [class]="c.phone ? 'vs-button-secondary' : 'vs-button-primary'"
              >Nhắn Zalo<span class="sr-only"> (mở trong thẻ mới)</span></a
            >
          </dd>
        </div>
      }
      @if (c.email) {
        <div>
          <dt class="flex items-center gap-3 text-label-sm text-muted uppercase"><svg lucideMail [strokeWidth]="1.75"></svg>Email</dt>
          <dd class="mt-1 text-body-md text-foreground">
            <a
              [href]="'mailto:' + c.email"
              class="max-sm:inline-flex max-sm:min-h-control max-sm:items-center break-all text-primary underline-offset-2 hover:underline"
              >{{ c.email }}</a
            >
          </dd>
        </div>
      }
      @if (c.address) {
        <div>
          <dt class="flex items-center gap-3 text-label-sm text-muted uppercase"><svg lucideMapPin [strokeWidth]="1.75"></svg>Địa chỉ</dt>
          <dd class="mt-1 text-body-md break-words whitespace-pre-line text-foreground">{{ c.address }}</dd>
        </div>
      }
      @if (c.businessHours) {
        <div>
          <dt class="flex items-center gap-3 text-label-sm text-muted uppercase">
            <svg lucideClock [strokeWidth]="1.75"></svg>Giờ làm việc
          </dt>
          <dd class="mt-1 text-body-md break-words whitespace-pre-line text-foreground tabular-nums">{{ c.businessHours }}</dd>
        </div>
      }
    </dl>
    @if (c.mapUrl) {
      <a [href]="c.mapUrl" target="_blank" rel="noopener noreferrer" class="vs-button vs-button-secondary vs-button-sm"
        ><svg lucideMapPin></svg>Xem bản đồ<span class="sr-only"> (mở trong thẻ mới)</span></a
      >
    }
  `,
})
export class ContactDetails {
  readonly contact = input.required<SiteContact>()
  protected readonly formatPhone = formatPhone
  protected readonly telHref = telHref
  protected readonly zaloHref = zaloHref
}
