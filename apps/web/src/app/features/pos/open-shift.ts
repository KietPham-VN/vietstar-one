import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Code } from '@connectrpc/connect'
import type { Branch } from '@vietstar/api-client/operations/branches'
import { ShiftService } from '@vietstar/api-client/operations/shifts'
import { fingerprintOf } from '../../core/forms/idempotency'
import { businessDate, formatBusinessDate, formatVnd, MAX_CASH_VND } from '../../core/operations/values'
import { injectMutation } from '../../core/query/query'
import { QueryClient } from '../../core/query/query-client'
import { ErrorAlert } from '../../shared/ui/alerts'
import { digitsValue, MAX_DIGITS, pressKey } from './cash'
import { NumberPad } from './number-pad'
import { PosSession } from './pos-session'

/**
 * Opening a shift with the cash in the drawer (OpenShift). Reading and keyboard order: the facts, the amount and its
 * pad, then the action.
 */
@Component({
  selector: 'vs-open-shift',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, ErrorAlert, NumberPad],
  template: `
    <form
      novalidate
      class="mx-auto grid w-full max-w-4xl gap-6 p-6 lg:grid-cols-2"
      (submit)="$event.preventDefault(); open()"
      aria-labelledby="open-shift-title"
    >
      <section class="space-y-4">
        <h1 id="open-shift-title" class="text-headline-lg">Mở ca</h1>
        <p class="text-body-md text-muted">Chi nhánh chưa có ca đang mở. Đếm tiền trong két rồi nhập số tiền đầu ca.</p>
        <dl class="divide-y divide-border rounded-md border border-border bg-surface">
          <div class="flex justify-between gap-4 px-4 py-3">
            <dt class="text-muted">Chi nhánh</dt>
            <dd class="text-label-lg">{{ branch().name }}</dd>
          </div>
          <div class="flex justify-between gap-4 px-4 py-3">
            <dt class="text-muted">Ngày kinh doanh</dt>
            <dd class="text-label-lg tabular-nums">{{ today() }}</dd>
          </div>
          <div class="flex justify-between gap-4 px-4 py-3">
            <dt class="text-muted">Người mở ca</dt>
            <dd class="text-label-lg">{{ session.userName() }}</dd>
          </div>
        </dl>
      </section>
      <section class="space-y-pos-gap lg:row-span-2">
        <label for="opening-cash" class="block text-label-lg">Tiền đầu ca (VND)</label>
        <input
          id="opening-cash"
          name="cash"
          inputmode="numeric"
          autocomplete="off"
          class="h-control w-full rounded-sm border border-border-strong bg-surface px-4 text-right text-headline-lg tabular-nums"
          [ngModel]="display()"
          (ngModelChange)="typed($event)"
          [attr.aria-invalid]="!!error()"
          [attr.aria-describedby]="error() ? 'opening-cash-error' : null"
        />
        @if (error()) {
          <p id="opening-cash-error" role="alert" class="text-body-sm text-error">{{ error() }}</p>
        }
        <vs-number-pad label="tiền đầu ca" [disabled]="opening.isPending()" (pressed)="digits.set(press(digits(), $event))" />
      </section>
      <section class="space-y-3">
        @if (opening.error()) {
          <vs-error-alert [error]="opening.error()" [overrides]="overrides" />
        }
        <button
          type="submit"
          class="vs-button vs-button-primary w-full"
          [disabled]="amount() === null || opening.isPending()"
          [attr.aria-busy]="opening.isPending()"
        >
          @if (opening.isPending()) {
            <span class="vs-spinner" aria-hidden="true"></span>
          }
          Mở ca với {{ amount() === null ? '…' : vnd(amount()) }} đ
        </button>
      </section>
    </form>
  `,
})
export class OpenShift {
  private readonly queryClient = inject(QueryClient)
  protected readonly session = inject(PosSession)
  /** Kept by the POS session: a shift whose answer was lost is opened again with its first key. */
  private readonly idempotency = this.session.key('open-shift')
  readonly branch = input.required<Branch>()

  protected readonly vnd = formatVnd
  protected readonly press = pressKey
  protected readonly overrides = { [Code.AlreadyExists]: 'Chi nhánh đã có ca đang mở. Tải lại để bán hàng trong ca đó.' }
  protected readonly opening = injectMutation(ShiftService.method.openShift)
  protected readonly digits = signal('')
  protected readonly amount = computed(() => digitsValue(this.digits()))
  protected readonly display = computed(() => (this.amount() === null ? '' : formatVnd(this.amount())))
  protected readonly today = computed(() =>
    formatBusinessDate(businessDate(this.branch().timeZone || 'Asia/Ho_Chi_Minh', new Date(this.session.now()))),
  )
  private readonly submitted = signal(false)
  protected readonly error = computed(() => {
    if (!this.submitted()) return undefined
    const amount = this.amount()
    if (amount === null) return 'Nhập tiền đầu ca, có thể là 0.'
    return amount > MAX_CASH_VND ? 'Số tiền quá lớn.' : undefined
  })

  /** Typing on a hardware keyboard: digits only (grouping dots are ignored). */
  protected typed(text: string): void {
    this.digits.set(
      text
        .replace(/\D/g, '')
        .replace(/^0+(?=\d)/, '')
        .slice(0, MAX_DIGITS),
    )
  }

  protected async open(): Promise<void> {
    this.submitted.set(true)
    const amount = this.amount()
    if (amount === null || amount > MAX_CASH_VND || this.opening.isPending()) return
    const input = { branchId: this.branch().id, openingCashVnd: amount }
    try {
      await this.idempotency.run(fingerprintOf(input), (idempotencyKey) => this.opening.mutate({ ...input, idempotencyKey }))
      this.session.report(undefined)
      this.queryClient.invalidate(ShiftService)
    } catch (error) {
      // The error alert shows the answer; a transient failure keeps the key for the retry.
      this.session.report(error)
    }
  }
}
