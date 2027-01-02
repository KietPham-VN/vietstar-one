import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core'
import { Router, RouterLink } from '@angular/router'
import { LucideTriangleExclamationPoint } from '@lucide/angular'
import { Code } from '@connectrpc/connect'
import { ErrorAlert } from '../../shared/ui/alerts'
import { ConfirmDialog } from '../../shared/ui/confirm-dialog'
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
    @if (submission.pending() && !submission.sending()) {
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
          <button type="button" class="vs-button vs-button-primary" (click)="resume()">Gửi lại</button>
        }
        @if (pending.orderId && submission.blocked() !== 'user') {
          <a class="vs-button vs-button-secondary" [routerLink]="['/pos', pending.branchCode]" [queryParams]="{ order: pending.orderId }"
            >Xem đơn</a
          >
        }
        <button type="button" class="vs-button vs-button-secondary" (click)="confirming.set(true)">Bỏ lần thêm này</button>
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
  protected readonly submission = inject(PosSubmission)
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
      const order = await this.submission.resume(() => undefined)
      if (order && pending?.branchCode === this.branchCode()) {
        await this.router.navigate(['/pos', this.branchCode()], { queryParams: { order: order.id }, replaceUrl: true })
      }
    } catch {
      // The failure shows in the notice, which the submission keeps unless the server refused the line.
    }
  }

  protected discard(): void {
    this.confirming.set(false)
    this.submission.discard()
  }
}
