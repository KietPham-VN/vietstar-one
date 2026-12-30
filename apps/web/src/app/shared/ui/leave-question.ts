import { ChangeDetectionStrategy, Component, inject } from '@angular/core'
import { UnsavedChanges } from '../../core/forms/unsaved-changes'
import { ConfirmDialog } from './confirm-dialog'

/** The question of `confirmLeaving`, once in the frame around the pages. Escape and the backdrop stay on the page. */
@Component({
  selector: 'vs-leave-question',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConfirmDialog],
  template: `
    <vs-confirm-dialog
      [open]="unsaved.answer() !== null"
      title="Bỏ thay đổi?"
      description="Nội dung bạn vừa nhập chưa được lưu và sẽ mất khi rời trang này."
      cancelLabel="Ở lại"
      confirmLabel="Bỏ thay đổi"
      [destructive]="true"
      (confirm)="unsaved.answer()?.(true)"
      (closed)="unsaved.answer()?.(false)"
    />
  `,
})
export class LeaveQuestion {
  protected readonly unsaved = inject(UnsavedChanges)
}
