import { ChangeDetectionStrategy, Component, input, type Signal, signal } from '@angular/core'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { ConfirmDialog } from '../../../shared/ui/confirm-dialog'

/** The status tag of menu master data: it is deactivated, never deleted. */
@Component({
  selector: 'vs-menu-status',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzTagModule],
  host: { class: 'inline-flex' },
  template: `<nz-tag [nzColor]="active() ? 'success' : 'default'">{{ active() ? 'Đang bán' : 'Ngừng bán' }}</nz-tag>`,
})
export class MenuStatus {
  readonly active = input.required<boolean>()
}

/**
 * Stopping or resuming the sale of a category, an item or a modifier group, confirmed first. `apply` sends the command
 * with the status wanted and resolves to whether it succeeded; the dialog stays open with the error otherwise.
 */
@Component({
  selector: 'vs-status-toggle',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzButtonModule, ConfirmDialog],
  host: { class: 'inline-flex' },
  template: `
    <button nz-button nzSize="small" type="button" [nzDanger]="active()" (click)="confirming.set(true)">
      {{ active() ? 'Ngừng bán' : 'Bán lại' }}<span class="sr-only"> {{ subject() }}</span>
    </button>
    @if (confirming()) {
      <vs-confirm-dialog
        [open]="true"
        [title]="(active() ? 'Ngừng bán ' : 'Bán lại ') + subject() + '?'"
        [description]="active() ? stopping() : resuming()"
        [confirmLabel]="active() ? 'Ngừng bán' : 'Bán lại'"
        [destructive]="active()"
        [pending]="state().isPending()"
        [error]="state().error()"
        (confirm)="confirm()"
        (closed)="close()"
      />
    }
  `,
})
export class StatusToggle {
  readonly active = input.required<boolean>()
  /** What changes, e.g. "món Cà phê sữa". */
  readonly subject = input.required<string>()
  readonly stopping = input.required<string>()
  readonly resuming = input.required<string>()
  /** The command's progress and error (a MenuCommand's mutation). */
  readonly state = input.required<{ isPending: Signal<boolean>; error: Signal<unknown>; reset: () => void }>()
  readonly apply = input.required<(active: boolean) => Promise<boolean>>()
  protected readonly confirming = signal(false)

  protected async confirm(): Promise<void> {
    if (await this.apply()(!this.active())) this.close()
  }

  protected close(): void {
    this.confirming.set(false)
    this.state().reset()
  }
}
