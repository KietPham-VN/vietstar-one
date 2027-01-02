import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, signal } from '@angular/core'
import { Router, RouterLink } from '@angular/router'
import { LucideTriangleExclamationPoint } from '@lucide/angular'
import { Code } from '@connectrpc/connect'
import { ErrorAlert } from '../../shared/ui/alerts'
import { ConfirmDialog } from '../../shared/ui/confirm-dialog'
import { PosSession } from './pos-session'
import { PosSubmission } from './pos-submission'

/**
 * The line sent without an answer, or the one that cannot be read back: what it was, why it can or cannot be sent
 * again, and the way out once the order has been checked, so it never keeps the counter closed.
 */
@Component({
  selector: 'vs-pending-notice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, LucideTriangleExclamationPoint, ConfirmDialog, ErrorAlert],
  template: `
    @if (submission.refused(); as refused) {
      <div
        role="alert"
        data-testid="pending-notice"
        class="flex flex-wrap items-center gap-pos-gap border-b border-warning bg-warning-container px-4 py-2 text-on-warning-container"
      >
        <div class="min-w-0 flex-1 basis-60">
          <p class="m-0 text-label-lg">Chưa thêm được: {{ refused.label }}</p>
          <vs-error-alert [error]="refused.error" [overrides]="overrides" />
        </div>
        <button type="button" class="vs-button vs-button-secondary" (click)="submission.refused.set(undefined)">Đã hiểu</button>
      </div>
    }
    @if (submission.pending() && (!submission.sending() || submission.resending() || submission.unsaved())) {
      @let pending = submission.pending()!;
      <div
        role="alert"
        data-testid="pending-notice"
        class="flex flex-wrap items-center gap-pos-gap border-b border-warning bg-warning-container px-4 py-2 text-on-warning-container"
      >
        <svg lucideTriangleExclamationPoint class="size-reading-icon shrink-0" aria-hidden="true"></svg>
        <div class="min-w-0 flex-1 basis-60">
          <p class="m-0 text-label-lg">Lần thêm chưa được xác nhận{{ submission.blocked() === 'user' ? '' : ': ' + pending.label }}</p>
          <p class="m-0 text-body-sm">{{ reason() }}</p>
          @if (submission.unsaved()) {
            <p class="m-0 text-body-sm">Trình duyệt không lưu được lần gửi này: đừng tải lại trang trước khi có xác nhận.</p>
          }
          @if (submission.failure(); as failure) {
            <vs-error-alert [error]="failure" [overrides]="overrides" />
          }
        </div>
        @if (!submission.blocked()) {
          <button type="button" class="vs-button vs-button-primary" [disabled]="submission.sending()" (click)="resume()">
            {{ submission.resending() ? 'Đang gửi…' : 'Gửi lại' }}
          </button>
        }
        @if (pending.orderId && submission.blocked() !== 'user') {
          <a class="vs-button vs-button-secondary" [routerLink]="['/pos', pending.branchCode]" [queryParams]="{ order: pending.orderId }"
            >Xem đơn</a
          >
        }
        <button type="button" class="vs-button vs-button-secondary" [disabled]="submission.sending()" (click)="confirming.set(true)">
          Bỏ lần thêm này
        </button>
      </div>
    } @else if (submission.corrupt()) {
      <div
        role="alert"
        data-testid="pending-notice"
        class="flex flex-wrap items-center gap-pos-gap border-b border-warning bg-warning-container px-4 py-2 text-on-warning-container"
      >
        <p class="m-0 min-w-0 flex-1 basis-60 text-label-lg">Không đọc được lần gửi dở trước đó. Kiểm tra đơn trước khi nhập lại.</p>
        <button type="button" class="vs-button vs-button-secondary" (click)="submission.corrupt.set(false)">Đã hiểu</button>
      </div>
    }
    <vs-confirm-dialog
      [open]="confirming() && !!submission.pending()"
      title="Bỏ lần thêm chưa xác nhận?"
      description="Món có thể đã được ghi. Hãy xem đơn trước: nhập lại một món đã ghi sẽ thành hai món."
      confirmLabel="Đã kiểm tra, bỏ"
      [destructive]="true"
      (confirm)="discard()"
      (closed)="confirming.set(false)"
    />
  `,
})
export class PendingNotice {
  private readonly router = inject(Router)
  private readonly destroyed = inject(DestroyRef)
  protected readonly submission = inject(PosSubmission)
  private readonly session = inject(PosSession)
  /** The branch code of the page. */
  readonly branchCode = input.required<string>()
  protected readonly confirming = signal(false)
  protected readonly overrides = {
    [Code.FailedPrecondition]: 'Không thêm được: đơn đã thanh toán, món không còn bán hoặc ca đã thay đổi.',
  }
  protected readonly reason = computed(() => {
    switch (this.submission.blocked()) {
      case 'expired':
        return 'Đã quá 12 giờ nên không gửi lại được. Kiểm tra đơn trước khi nhập lại.'
      case 'user':
        return 'Lần thêm này của người dùng khác nên không gửi lại được.'
      case 'branch':
        return `Lần thêm này ở chi nhánh ${this.submission.pending()?.branchCode ?? ''}. Mở chi nhánh đó để gửi lại.`
      case 'shift':
        return 'Ca đã thay đổi nên không gửi lại được. Kiểm tra đơn trước khi nhập lại.'
      case 'permission':
        return 'Bạn không còn bán hàng được trong ca này nên không gửi lại được.'
      case 'conflict':
        return 'Máy chủ đã nhận lần gửi này với nội dung khác. Kiểm tra đơn trước khi nhập lại.'
      default:
        return 'Gửi lại để lấy món đã ghi, hoặc ghi đúng một lần. Chưa thêm món khác hay thu tiền được.'
    }
  })

  protected async resume(): Promise<void> {
    const pending = this.submission.pending()
    try {
      // The order a first line creates goes into the address at once, whether or not the line then goes in.
      const order = await this.submission.resume((created) => this.open(created.id, pending?.branchCode))
      // The server answered: the unreachable banner of the first send goes.
      if (order) this.session.report(undefined)
      if (pending?.orderId) await this.open(pending.orderId, pending.branchCode)
    } catch (error) {
      this.session.report(error)
      // The failure shows in the notice, which the submission keeps unless the server refused the line.
    }
  }

  private async open(order: string, branchCode: string | undefined): Promise<void> {
    // Left during the resend: the page the cashier chose stays.
    if (this.destroyed.destroyed || branchCode !== this.branchCode()) return
    await this.router.navigate(['/pos', branchCode], { queryParams: { order }, replaceUrl: true })
  }

  protected discard(): void {
    this.confirming.set(false)
    this.submission.discard()
  }
}
