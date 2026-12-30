import { ChangeDetectionStrategy, Component, computed, input, type Signal } from '@angular/core'
import { Code } from '@connectrpc/connect'
import { NzAlertModule } from 'ng-zorro-antd/alert'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { connectCode, errorMessage } from '../../core/errors'

/**
 * A failed command's Vietnamese message, chosen by the status code. A
 * conflict (Aborted: the record changed elsewhere) offers to reload the page.
 */
@Component({
  selector: 'vs-error-alert',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzAlertModule, NzButtonModule],
  host: { class: 'block' },
  template: `
    @if (error() !== undefined && error() !== null) {
      <nz-alert nzType="error" [nzMessage]="message()" [nzAction]="aborted() ? reload : null" role="alert" />
      <ng-template #reload>
        <button nz-button nzType="link" nzSize="small" type="button" (click)="reloadPage()">Tải lại trang</button>
      </ng-template>
    }
  `,
})
export class ErrorAlert {
  readonly error = input<unknown>()
  /** Text to show instead of the generic message for specific codes. */
  readonly overrides = input<Partial<Record<Code, string>>>({})
  protected readonly aborted = computed(() => connectCode(this.error()) === Code.Aborted)
  protected readonly message = computed(() => {
    const code = connectCode(this.error())
    return (code !== undefined && this.overrides()[code]) || errorMessage(this.error())
  })

  protected reloadPage(): void {
    window.location.reload()
  }
}

/** Warns that the record changed elsewhere while this form had unsaved edits. */
@Component({
  selector: 'vs-changed-elsewhere-alert',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzAlertModule, NzButtonModule],
  // Without a warning it takes no place, so the form starts where every other form does.
  host: { class: 'block empty:hidden' },
  template: `
    @if (baseline().changedElsewhere()) {
      <nz-alert
        nzType="warning"
        nzMessage="Đã được người khác thay đổi"
        nzDescription="Các thay đổi chưa lưu của bạn vẫn được giữ, nhưng sẽ không lưu được cho đến khi bạn bỏ chúng và bắt đầu từ phiên bản mới nhất."
        [nzAction]="discard"
        role="alert"
      />
      <ng-template #discard>
        <button nz-button nzSize="small" type="button" (click)="baseline().discard()">Bỏ thay đổi của tôi</button>
      </ng-template>
    }
  `,
})
export class ChangedElsewhereAlert {
  readonly baseline = input.required<{ changedElsewhere: Signal<boolean>; discard: () => void }>()
}
