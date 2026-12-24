import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core'
import { LucideExternalLink, LucidePhone } from '@lucide/angular'
import { LeadSource } from '@vietstar/api-client/catalog'
import type { Lead, ZaloStatus } from '@vietstar/api-client/catalog/leads'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { telHref, zaloHref } from '../../../core/catalog/catalog'
import { P } from '../../../core/identity/permissions'
import { CurrentUser } from '../../../core/session/current-user'
import { Can } from '../../../shared/ui/can'
import { DateTime } from '../../../shared/ui/form-field'
import { ZALO_CHOICES, zaloLabel } from './lead-labels'

// The parts of a lead, laid out as table cells on a wide screen and stacked in a card on a narrow one.

export function sourceLabel(source: LeadSource): string {
  return source === LeadSource.HOME_PAGE ? 'Trang chủ' : 'Trang liên hệ'
}

/** The two marks a staff member records; an update always sends both, so the one not changed keeps its value. */
export interface LeadMark {
  readonly lead: Lead
  readonly zalo: ZaloStatus
  readonly contacted: boolean
}

/** Who left the number, with the ways to reach them side by side. */
@Component({
  selector: 'vs-lead-customer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideExternalLink, LucidePhone],
  template: `
    <div class="text-label-lg break-words text-foreground">{{ lead().name }}</div>
    <div class="-ml-2 flex flex-wrap items-center">
      <a
        class="inline-flex min-h-11 items-center gap-1.5 rounded-sm px-2 text-body-md whitespace-nowrap text-primary tabular-nums hover:underline"
        [href]="tel(lead().phone)"
        [attr.aria-label]="'Gọi ' + lead().name + ': ' + lead().phone"
        ><svg lucidePhone class="size-4" aria-hidden="true"></svg>{{ lead().phone }}</a
      >
      <a
        class="inline-flex min-h-11 items-center gap-1.5 rounded-sm px-2 text-body-md whitespace-nowrap text-primary hover:underline"
        [href]="zalo(lead().phone)"
        target="_blank"
        rel="noopener noreferrer"
        [attr.aria-label]="'Mở Zalo của ' + lead().name + ' (mở trong thẻ mới)'"
        >Mở Zalo<svg lucideExternalLink class="size-3.5" aria-hidden="true"></svg
      ></a>
    </div>
  `,
})
export class LeadCustomer {
  readonly lead = input.required<Lead>()
  protected readonly tel = telHref
  protected readonly zalo = zaloHref
}

/** What fits in the two lines a closed note shows. */
const SHORT_NOTE = 70

/** The visitor's note: two lines, and the whole of a longer one on request. */
@Component({
  selector: 'vs-lead-note',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzButtonModule],
  template: `
    @if (lead().note; as note) {
      <p class="text-body-md break-words whitespace-pre-line" [class.line-clamp-2]="long() && !open()">{{ note }}</p>
      @if (long()) {
        <button
          nz-button
          nzType="link"
          type="button"
          class="-ml-4 min-h-11"
          [attr.aria-expanded]="open()"
          [attr.aria-label]="(open() ? 'Thu gọn nhu cầu của ' : 'Xem thêm nhu cầu của ') + lead().name"
          (click)="open.set(!open())"
        >
          {{ open() ? 'Thu gọn' : 'Xem thêm' }}
        </button>
      }
    } @else {
      <span class="text-muted">Không ghi nhu cầu</span>
    }
  `,
})
export class LeadNote {
  readonly lead = input.required<Lead>()
  protected readonly open = signal(false)
  protected readonly long = computed(() => this.lead().note.length > SHORT_NOTE || this.lead().note.split('\n').length > 2)
}

/** Whether the number has a Zalo account: one select for those who manage leads, the result alone for readers. */
@Component({
  selector: 'vs-lead-zalo',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzTagModule],
  template: `
    @if (canManage()) {
      <select
        #field
        class="vs-native-select h-11 w-44"
        [attr.aria-label]="'Zalo của ' + lead().name"
        [disabled]="disabled()"
        (change)="change(field)"
      >
        @for (choice of choices; track choice.value) {
          <option [value]="choice.value" [selected]="choice.value === lead().zalo">{{ choice.label }}</option>
        }
      </select>
    } @else {
      <nz-tag>{{ label(lead().zalo) }}</nz-tag>
    }
  `,
})
export class LeadZalo {
  readonly lead = input.required<Lead>()
  readonly disabled = input.required<boolean>()
  readonly mark = output<LeadMark>()
  private readonly currentUser = inject(CurrentUser)
  protected readonly canManage = computed(() => this.currentUser.can(P.leadsManage))
  protected readonly choices = ZALO_CHOICES
  protected readonly label = zaloLabel

  protected change(field: HTMLSelectElement): void {
    const chosen = ZALO_CHOICES.find((choice) => String(choice.value) === field.value)
    // Until the server confirms, the field shows what is recorded.
    field.value = String(this.lead().zalo)
    if (chosen) this.mark.emit({ lead: this.lead(), zalo: chosen.value, contacted: this.lead().contactedAt !== undefined })
  }
}

/** Whether staff contacted the visitor, and since when. */
@Component({
  selector: 'vs-lead-contact',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DateTime],
  template: `
    @if (canManage()) {
      <label class="flex min-h-11 w-fit cursor-pointer items-center gap-2 text-body-md">
        <input
          #box
          type="checkbox"
          class="vs-native-checkbox mt-0"
          [checked]="lead().contactedAt !== undefined"
          [disabled]="disabled()"
          [attr.aria-label]="'Đã liên hệ: ' + lead().name"
          (change)="change(box)"
        />
        Đã liên hệ
      </label>
    } @else {
      {{ lead().contactedAt ? 'Đã liên hệ' : 'Chưa liên hệ' }}
    }
    @if (disabled()) {
      <div class="text-body-sm text-muted">Đang lưu…</div>
    } @else if (lead().contactedAt) {
      <div class="text-body-sm text-muted"><vs-date-time [value]="lead().contactedAt" /></div>
    }
  `,
})
export class LeadContact {
  readonly lead = input.required<Lead>()
  readonly disabled = input.required<boolean>()
  readonly mark = output<LeadMark>()
  private readonly currentUser = inject(CurrentUser)
  protected readonly canManage = computed(() => this.currentUser.can(P.leadsManage))

  protected change(box: HTMLInputElement): void {
    const contacted = box.checked
    // Until the server confirms, the box shows what is recorded.
    box.checked = !contacted
    this.mark.emit({ lead: this.lead(), zalo: this.lead().zalo, contacted })
  }
}

/** What is rarely needed: when the request is deleted by itself and, apart from the daily actions, deleting it now. */
@Component({
  selector: 'vs-lead-details',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzButtonModule, Can, DateTime],
  host: { class: 'block' },
  template: `
    <details>
      <summary class="flex min-h-11 w-fit cursor-pointer items-center text-body-md text-primary hover:underline">
        Chi tiết<span class="sr-only"> của {{ lead().name }}</span>
      </summary>
      <p class="text-body-sm text-muted">Tự động xóa lúc<br /><vs-date-time class="text-foreground" [value]="lead().expiresAt" /></p>
      <div *vsCan="P.leadsDelete" class="mt-2 border-t border-border pt-2">
        <button
          nz-button
          nzDanger
          type="button"
          class="min-h-11"
          [disabled]="disabled()"
          [attr.aria-label]="'Xóa thông tin của ' + lead().name"
          (click)="erase.emit(lead())"
        >
          Xóa thông tin
        </button>
      </div>
    </details>
  `,
})
export class LeadDetails {
  readonly lead = input.required<Lead>()
  readonly disabled = input.required<boolean>()
  readonly erase = output<Lead>()
  protected readonly P = P
}
