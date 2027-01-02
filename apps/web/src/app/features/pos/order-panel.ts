import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  output,
  untracked,
  viewChild,
} from '@angular/core'
import { LucideBanknote, LucideChevronDown, LucideChevronUp } from '@lucide/angular'
import { type Order, PaymentStatus } from '@vietstar/api-client/operations/orders'
import { orderNumber } from '../../core/operations/status'
import { formatVnd } from '../../core/operations/values'
import { keepFocusOf, OutdatedNotice } from '../../shared/ui/states'
import { modifierNames } from './modifier-choice'
import { PaymentTag, PreparationTag } from './pos-tags'

/**
 * The order being taken: its ticket, the two status tags, its lines and the server's total. From 1024 px it is a
 * column beside the menu; on a portrait tablet it is a bar at the bottom (count, total, payment) that opens the lines.
 */
@Component({
  selector: 'vs-order-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideBanknote, LucideChevronDown, LucideChevronUp, OutdatedNotice, PaymentTag, PreparationTag],
  host: { class: 'flex min-h-0 flex-col bg-surface' },
  template: `
    @if (phone() && !expanded()) {
      <div class="space-y-1 px-3 py-2" data-testid="order-bar">
        <p class="m-0 text-body-sm text-muted" role="status">{{ added() }}</p>
        @if (outdated()) {
          <vs-outdated-notice text="Chưa đọc lại được đơn này." (retry)="retry.emit()" />
        }
        <div class="flex items-center justify-between gap-3">
          <div class="min-w-0">
            <p class="m-0 text-label-lg">{{ order() ? 'Vé ' + order()?.ticket : 'Đơn mới' }} · {{ count() }} món</p>
            <p class="m-0 text-headline-sm tabular-nums">{{ outdated() ? '—' : vnd(total()) }}</p>
          </div>
          <button type="button" data-toggle class="vs-button vs-button-primary" (click)="toggled.emit()">Xem đơn</button>
        </div>
      </div>
    } @else {
      <div class="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div class="min-w-0 space-y-2">
          <div class="flex items-baseline gap-3">
            <h2 class="text-headline-md whitespace-nowrap">{{ order() ? 'Vé ' + order()?.ticket : 'Đơn mới' }}</h2>
            @if (order(); as o) {
              <code class="font-mono text-label-sm text-muted">{{ code(o.number) }}</code>
              <span class="text-body-sm text-muted">Mang đi</span>
            }
          </div>
          @if (order(); as o) {
            <div class="flex flex-wrap gap-2">
              <vs-payment-tag [status]="o.paymentStatus" />
              <vs-preparation-tag [status]="o.fulfillmentStatus" />
            </div>
          }
        </div>
        @if (!wide()) {
          <button
            type="button"
            class="vs-button vs-button-ghost vs-button-sm"
            data-toggle
            [attr.aria-expanded]="expanded()"
            aria-controls="order-lines"
            (click)="toggled.emit()"
          >
            @if (expanded()) {
              <svg lucideChevronDown aria-hidden="true"></svg>Thu gọn
            } @else {
              <svg lucideChevronUp aria-hidden="true"></svg>Xem đơn
            }
          </button>
        }
      </div>
      @if (outdated()) {
        <vs-outdated-notice #notice class="m-3" text="Chưa đọc lại được đơn này. Tải lại đơn trước khi thu tiền." (retry)="retry.emit()" />
      }
      @if (wide() || expanded()) {
        <ul id="order-lines" class="min-h-0 flex-1 divide-y divide-border overflow-y-auto" aria-label="Các món trong đơn">
          @for (line of order()?.lines ?? []; track line.id) {
            <li class="flex justify-between gap-3 px-4 py-3">
              <div class="min-w-0 space-y-1">
                <p>{{ line.quantity }} × {{ line.itemName }}{{ line.variantName ? ' · ' + line.variantName : '' }}</p>
                @if (line.modifiers.length > 0) {
                  <p class="text-body-sm text-muted">{{ modifierNames(line) }}</p>
                }
                @if (line.note) {
                  <p class="text-body-sm text-muted">Ghi chú: {{ line.note }}</p>
                }
              </div>
              <span class="tabular-nums">{{ vnd(line.amountVnd) }}</span>
            </li>
          } @empty {
            <li class="space-y-1 px-4 py-6 text-center text-muted">
              <p class="text-label-lg text-foreground">Chưa có món nào trong đơn</p>
              <p class="text-body-sm">Chọn món trong thực đơn để bắt đầu.</p>
            </li>
          }
        </ul>
      }
      <div class="mt-auto space-y-3 border-t border-border px-4 py-3">
        <div class="flex items-baseline justify-between gap-3">
          <span class="text-body-sm text-muted">Tổng cộng · {{ count() }} món</span>
          <span class="text-headline-lg tabular-nums" data-testid="order-total">{{ outdated() ? '—' : vnd(order()?.totalVnd) }}</span>
        </div>
        <div class="flex gap-pos-gap">
          <button type="button" class="vs-button vs-button-secondary" [disabled]="busy() || held()" (click)="startNew.emit()">
            Đơn mới
          </button>
          @if (canCollect()) {
            <button
              type="button"
              class="vs-button vs-button-primary flex-1"
              [disabled]="!(payable() || (paid() && recoverable())) || (outdated() && !recoverable()) || busy() || held()"
              (click)="pay.emit()"
            >
              <svg lucideBanknote aria-hidden="true"></svg
              >{{ paid() ? (recoverable() ? 'Xem lại lần thu tiền' : 'Đã thanh toán') : 'Thu tiền mặt' }}
            </button>
          }
        </div>
      </div>
    }
  `,
})
export class OrderPanel {
  readonly order = input<Order>()
  readonly branchCode = input.required<string>()
  readonly canCollect = input(false)
  /** A payment of this order has no answer yet: even paid, it can be confirmed again to see the server's change. */
  readonly recoverable = input(false)
  /** A command is running: no new order or payment until it has an answer. */
  readonly busy = input(false)
  /** A line is unanswered: no new order or payment until it is. */
  readonly held = input(false)
  /** From 1024 px: the panel is a column and its lines always show. */
  readonly wide = input(true)
  /** The order could not be read again: what it shows may be old, so no total and no new payment until it is. */
  readonly outdated = input(false)
  readonly phone = input(false)
  /** The lines are open: always from 1024 px, on request below. */
  readonly expanded = input(false)
  readonly toggled = output()
  /** What the phone's bar says was just added. */
  readonly added = input('')
  readonly retry = output()
  readonly startNew = output()
  readonly pay = output()

  protected readonly vnd = formatVnd
  protected readonly modifierNames = modifierNames
  protected readonly count = computed(() => (this.order()?.lines ?? []).reduce((sum, line) => sum + line.quantity, 0))
  protected readonly total = computed(() => this.order()?.totalVnd ?? 0n)
  protected readonly paid = computed(() => this.order()?.paymentStatus === PaymentStatus.PAID)
  protected readonly payable = computed(() => !!this.order() && !this.paid() && (this.order()?.lines.length ?? 0) > 0)

  private readonly notice = viewChild<unknown, ElementRef<HTMLElement>>('notice', { read: ElementRef })

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef)
    keepFocusOf(this.notice, this.outdated, () => host.nativeElement)
    // A phone swaps the bar for the panel and back, button and all: the focus follows to the other one.
    let shown: boolean | undefined
    afterRenderEffect(() => {
      const expanded = this.expanded()
      if (shown !== undefined && shown !== expanded && untracked(this.phone)) {
        host.nativeElement.querySelector<HTMLElement>('[data-toggle]')?.focus()
      }
      shown = expanded
    })
  }

  protected code(number: bigint): string {
    return orderNumber(this.branchCode(), number)
  }
}
