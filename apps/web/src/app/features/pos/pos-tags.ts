import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core'
import { LucideCheck, LucideCircle, LucideCircleExclamationPoint, LucideLoaderCircle } from '@lucide/angular'
import { LineStatus, PaymentStatus } from '@vietstar/api-client/operations/orders'
import { lineStatusLabel, paymentStatusLabel } from '../../core/operations/status'

type Tone = 'neutral' | 'success' | 'warning' | 'info'

const TONES: Readonly<Record<Tone, string>> = {
  neutral: 'border-border-strong bg-surface-subtle text-foreground',
  success: 'border-success bg-success-container text-on-success-container',
  warning: 'border-warning bg-warning-container text-on-warning-container',
  info: 'border-info bg-info-container text-on-info-container',
}

/**
 * A POS status tag: text and an icon, so color is never the only signal (W8 §4), at the POS's 14 px (nz-tag is 12 px).
 * Payment and preparation are always two separate tags.
 */
@Component({
  selector: 'vs-pos-tag',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideCheck, LucideCircle, LucideCircleExclamationPoint, LucideLoaderCircle],
  host: { class: 'inline-flex' },
  template: `
    <span class="inline-flex items-center gap-1.5 rounded-xs border px-2 py-0.5 text-label-sm whitespace-nowrap" [class]="toneClass()">
      @switch (icon()) {
        @case ('check') {
          <svg lucideCheck class="size-4" aria-hidden="true"></svg>
        }
        @case ('alert') {
          <svg lucideCircleExclamationPoint class="size-4" aria-hidden="true"></svg>
        }
        @case ('progress') {
          <svg lucideLoaderCircle class="size-4" aria-hidden="true"></svg>
        }
        @default {
          <svg lucideCircle class="size-4" aria-hidden="true"></svg>
        }
      }
      {{ text() }}
    </span>
  `,
})
export class PosTag {
  readonly text = input.required<string>()
  readonly tone = input<Tone>('neutral')
  readonly icon = input<'check' | 'alert' | 'progress' | 'none'>('none')
  protected readonly toneClass = computed(() => TONES[this.tone()])
}

/** The payment tag of an order. */
@Component({
  selector: 'vs-payment-tag',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PosTag],
  template: `<vs-pos-tag [text]="label()" [tone]="paid() ? 'success' : 'warning'" [icon]="paid() ? 'check' : 'alert'" />`,
})
export class PaymentTag {
  readonly status = input.required<PaymentStatus>()
  protected readonly paid = computed(() => this.status() === PaymentStatus.PAID)
  protected readonly label = computed(() => paymentStatusLabel(this.status()))
}

/** The preparation tag of a line or an order. */
@Component({
  selector: 'vs-preparation-tag',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PosTag],
  template: `<vs-pos-tag [text]="label()" [tone]="tone()" [icon]="icon()" />`,
})
export class PreparationTag {
  readonly status = input.required<LineStatus>()
  protected readonly label = computed(() => lineStatusLabel(this.status()) || 'Mới tạo')
  protected readonly tone = computed<Tone>(() => {
    switch (this.status()) {
      case LineStatus.PREPARING:
        return 'info'
      case LineStatus.PREPARED:
      case LineStatus.SERVED:
        return 'success'
      default:
        return 'neutral'
    }
  })
  protected readonly icon = computed(() => {
    switch (this.status()) {
      case LineStatus.PREPARING:
        return 'progress' as const
      case LineStatus.PREPARED:
      case LineStatus.SERVED:
        return 'check' as const
      default:
        return 'none' as const
    }
  })
}
