import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DOCUMENT,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Code } from '@connectrpc/connect'
import { type Order, PaymentStatus } from '@vietstar/api-client/operations/orders'
import { type Payment, PaymentService } from '@vietstar/api-client/operations/payments'
import { fingerprintOf } from '../../core/forms/idempotency'
import { formatVnd } from '../../core/operations/values'
import { injectMutation } from '../../core/query/query'
import { ErrorAlert } from '../../shared/ui/alerts'
import { Dialog } from '../../shared/ui/dialog'
import { keepFocusOf, OutdatedNotice } from '../../shared/ui/states'
import { digitsValue, expectedChange, MAX_DIGITS, pressKey, quickAmounts } from './cash'
import { NumberPad } from './number-pad'
import { PosSession } from './pos-session'

/**
 * Cash payment of a whole order (CollectCashPayment). The amount due is the server's total; the change shown before
 * confirming is a check value, and after confirming the dialog shows the server's change until the cashier closes it.
 * The request carries one idempotency key, so a double tap or a resend after a timeout never collects twice.
 */
@Component({
  selector: 'vs-cash-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, Dialog, ErrorAlert, NumberPad, OutdatedNotice],
  template: `
    <vs-dialog
      #dialog
      [open]="open()"
      [title]="paid() ? 'Đã thu tiền' : 'Thu tiền mặt'"
      scope="vs-pos"
      [busy]="collect.isPending()"
      [autoFocus]="paid() ? '#cash-done' : '#cash-received'"
      width="w-[min(34rem,calc(100vw-2rem))]"
      (closed)="close()"
    >
      @if (paid(); as payment) {
        <dl class="space-y-3" aria-live="polite">
          <div class="flex items-baseline justify-between">
            <dt class="text-muted">Đã thu</dt>
            <dd class="text-headline-sm tabular-nums">{{ vnd(payment.amountVnd) }}</dd>
          </div>
          <div class="flex items-baseline justify-between">
            <dt class="text-muted">Khách đưa</dt>
            <dd class="text-headline-sm tabular-nums">{{ vnd(payment.receivedVnd) }}</dd>
          </div>
          <div class="flex items-baseline justify-between border-t border-border pt-3">
            <dt class="text-label-lg">Tiền thối</dt>
            <dd class="text-headline-lg tabular-nums" data-testid="server-change">{{ vnd(payment.changeVnd) }}</dd>
          </div>
        </dl>
      } @else {
        <form id="cash-form" novalidate class="space-y-4" (submit)="$event.preventDefault(); confirm()">
          @if (recovering()) {
            <p class="text-body-md" role="status">
              Đơn đã được ghi nhận thanh toán. Xác nhận lại với số tiền đã nhập để xem lần thu đó; máy chủ không thu thêm lần nữa.
            </p>
          }
          <div class="flex items-baseline justify-between">
            <span class="text-label-lg">Cần thu</span>
            <span class="text-headline-lg tabular-nums" data-testid="amount-due">{{ outdated() ? '—' : vnd(total()) }}</span>
          </div>
          @if (outdated()) {
            <vs-outdated-notice #notice [text]="outdatedText()" (retry)="retry.emit()" />
          }
          <div class="space-y-2">
            <label for="cash-received" class="block text-label-lg">Khách đưa (VND)</label>
            <input
              id="cash-received"
              name="received"
              inputmode="numeric"
              autocomplete="off"
              class="h-control w-full rounded-sm border border-border-strong bg-surface px-4 text-right text-headline-md tabular-nums"
              [ngModel]="display()"
              (ngModelChange)="typed($event)"
              aria-describedby="cash-change-hint"
            />
          </div>
          <div class="flex flex-wrap gap-pos-gap" role="group" aria-label="Số tiền nhanh">
            <button type="button" class="vs-button vs-button-secondary" [disabled]="outdated()" (click)="digits.set(total().toString())">
              Đủ tiền
            </button>
            @for (amount of quick(); track amount) {
              <button type="button" class="vs-button vs-button-secondary tabular-nums" (click)="digits.set(amount.toString())">
                {{ vnd(amount) }}
              </button>
            }
          </div>
          <vs-number-pad label="số tiền khách đưa" [disabled]="collect.isPending()" (pressed)="digits.set(press(digits(), $event))" />
        </form>
      }
      <ng-container vsDialogActions>
        @if (paid()) {
          <button id="cash-done" type="button" class="vs-button vs-button-primary" (click)="dialog.close()">Xong, sang đơn mới</button>
        } @else {
          <!-- Here rather than in the form, which scrolls on a low screen: the change and a failure stay beside the button. -->
          <div class="flex w-full items-center justify-between gap-3">
            <div>
              <p class="m-0 text-label-lg">Tiền thối dự kiến</p>
              <p id="cash-change-hint" class="m-0 text-body-sm text-muted">Chỉ để đối chiếu: máy chủ xác nhận số tiền thu và tiền thối.</p>
            </div>
            <span class="text-headline-md tabular-nums" data-testid="expected-change">{{ change() === null ? '—' : vnd(change()) }}</span>
          </div>
          @if (collect.error()) {
            <vs-error-alert class="w-full" [error]="collect.error()" [overrides]="overrides" />
          }
          <button type="button" class="vs-button vs-button-secondary" (click)="dialog.close()">Hủy</button>
          <button
            type="submit"
            form="cash-form"
            class="vs-button vs-button-primary"
            [disabled]="!allowed() || collect.isPending()"
            [attr.aria-busy]="collect.isPending()"
          >
            @if (collect.isPending()) {
              <span class="vs-spinner" aria-hidden="true"></span>
            }
            Xác nhận đã thu
          </button>
        }
      </ng-container>
    </vs-dialog>
  `,
})
export class CashDialog {
  private readonly session = inject(PosSession)
  private readonly injector = inject(Injector)
  private readonly document = inject(DOCUMENT)
  /** Kept by the POS session, not per opening or dialog: an unresolved attempt keeps its key (renewed otherwise). */
  private readonly idempotency = this.session.key('cash')
  readonly order = input.required<Order>()
  readonly open = input.required<boolean>()
  /** The order could not be read again: no amount to collect, and no payment but the one still without an answer. */
  readonly outdated = input(false)
  readonly retry = output()
  /** The server confirmed the payment (the order is paid). */
  readonly collected = output<Payment>()
  /** The dialog closed; `paid` says whether it closed after a payment. */
  readonly closed = output<{ paid: boolean }>()

  protected readonly vnd = formatVnd
  protected readonly press = pressKey
  protected readonly overrides = {
    [Code.InvalidArgument]: 'Số tiền khách đưa ít hơn số cần thu.',
    [Code.FailedPrecondition]: 'Không thu được: đơn đã thanh toán, đơn chưa có món, hoặc bạn không tham gia ca đang mở.',
  }
  protected readonly collect = injectMutation(PaymentService.method.collectCashPayment)
  protected readonly digits = signal('')
  protected readonly paid = signal<Payment | undefined>(undefined)
  protected readonly total = computed(() => this.order().totalVnd)
  /** The order already shows as paid: confirming again only recovers the lost answer. */
  protected readonly recovering = computed(() => this.order().paymentStatus === PaymentStatus.PAID)
  protected readonly received = computed(() => digitsValue(this.digits()))
  protected readonly display = computed(() => (this.received() === null ? '' : formatVnd(this.received())))
  protected readonly change = computed(() => (this.outdated() ? null : expectedChange(this.total(), this.received())))
  protected readonly quick = computed(() => (this.outdated() ? [] : quickAmounts(this.total())))
  /** The payment of this order whose answer was lost. */
  private readonly unanswered = computed(() => {
    const pending = this.session.pendingCash()
    return pending?.orderId === this.order().id ? pending : undefined
  })
  /** Another amount would be a new payment (it gets its own key), so an outdated order takes the unanswered one only. */
  protected readonly allowed = computed(() =>
    this.outdated() ? this.digits() === this.unanswered()?.receivedVnd.toString() : this.change() !== null,
  )
  protected readonly outdatedText = computed(() => {
    const pending = this.unanswered()
    return pending
      ? `Chưa đọc lại được đơn này. Chỉ xác nhận lại được lần thu ${formatVnd(pending.receivedVnd)} chưa có phản hồi.`
      : 'Chưa đọc lại được đơn này. Tải lại đơn trước khi thu tiền.'
  })
  private readonly notice = viewChild<unknown, ElementRef<HTMLElement>>('notice', { read: ElementRef })

  constructor() {
    keepFocusOf(this.notice, this.outdated, () => this.document.getElementById('cash-received'))
    effect(() => {
      if (!this.open()) return
      untracked(() => {
        // While this order's last payment has no answer (its key is kept by the POS session, through reopenings and a
        // replaced screen), the amount comes back, and with it the same key: confirming again returns the payment the
        // server may already have taken instead of being refused as a second one.
        this.digits.set(this.unanswered()?.receivedVnd.toString() ?? '')
        this.paid.set(undefined)
        this.collect.reset()
      })
    })
  }

  protected typed(text: string): void {
    this.digits.set(
      text
        .replace(/\D/g, '')
        .replace(/^0+(?=\d)/, '')
        .slice(0, MAX_DIGITS),
    )
  }

  protected async confirm(): Promise<void> {
    const received = this.received()
    if (!this.allowed() || received === null || this.collect.isPending()) return
    const input = this.attempt(received)
    try {
      const response = await this.idempotency.run(fingerprintOf(input), (idempotencyKey) =>
        this.collect.mutate({ ...input, idempotencyKey }),
      )
      this.session.report(undefined)
      this.session.pendingCash.set(undefined)
      if (response.payment) {
        this.paid.set(response.payment)
        this.collected.emit(response.payment)
        // The form, and the button that had focus, are gone: the result's action takes focus.
        afterNextRender(() => this.document.getElementById('cash-done')?.focus(), { injector: this.injector })
      }
    } catch (error) {
      this.session.report(error)
      this.session.pendingCash.set(this.idempotency.unresolved(fingerprintOf(input)) ? input : undefined)
    }
  }

  /** What a confirmation sends, apart from its key; its fingerprint selects the key. */
  private attempt(receivedVnd: bigint) {
    return { orderId: this.order().id, receivedVnd }
  }

  protected close(): void {
    this.closed.emit({ paid: this.paid() !== undefined })
  }
}
