import { Dialog, type DialogRef } from '@angular/cdk/dialog'
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  input,
  output,
  signal,
  type TemplateRef,
  untracked,
  viewChild,
} from '@angular/core'
import type { Code } from '@connectrpc/connect'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { ErrorAlert } from './alerts'

let nextId = 0

/**
 * `alertdialog` confirmation for destructive or irreversible actions, with
 * the command's progress and error. Built on the CDK dialog because NG-ZORRO's
 * modal is always `role="dialog"`; the CDK gives focus trapping, Escape and
 * focus restoration. Closing (Escape, "Hủy", the browser's Back) emits `closed`; the caller resets
 * its mutation there, so reopening starts clean. Project extra content.
 */
@Component({
  selector: 'vs-confirm-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzButtonModule, ErrorAlert],
  host: { '[attr.title]': 'null' },
  template: `
    <ng-template #panel>
      <div class="w-[min(28rem,calc(100vw-2rem))] overflow-hidden rounded-md border border-border bg-surface shadow-overlay">
        <div class="space-y-2 px-dialog pt-dialog pb-4">
          <h2 [id]="titleId" class="text-headline-sm text-foreground">{{ title() }}</h2>
          <p [id]="descriptionId" class="text-body-md text-muted">{{ description() }}</p>
          <ng-content />
          @if (error() !== undefined && error() !== null) {
            <vs-error-alert class="mt-3" [error]="error()" [overrides]="overrides()" />
          }
        </div>
        <div class="flex justify-end gap-actions border-t border-border px-dialog py-bar">
          <button nz-button nzSize="small" type="button" (click)="dismiss()">{{ cancelLabel() }}</button>
          <button
            nz-button
            nzType="primary"
            nzSize="small"
            type="button"
            [nzDanger]="destructive()"
            [nzLoading]="pending()"
            (click)="confirm.emit()"
          >
            {{ confirmLabel() }}
          </button>
        </div>
      </div>
    </ng-template>
  `,
})
export class ConfirmDialog {
  private readonly dialog = inject(Dialog)
  private readonly panel = viewChild.required<TemplateRef<unknown>>('panel')
  private ref: DialogRef | undefined

  readonly open = input.required<boolean>()
  readonly title = input.required<string>()
  readonly description = input.required<string>()
  readonly confirmLabel = input.required<string>()
  readonly cancelLabel = input('Hủy')
  readonly destructive = input(false)
  readonly pending = input(false)
  readonly error = input<unknown>()
  /** Messages for error codes the command gives a meaning to, as on `vs-error-alert`. */
  readonly overrides = input<Partial<Record<Code, string>>>({})
  readonly confirm = output()
  readonly closed = output()

  protected readonly titleId = `vs-confirm-title-${nextId}`
  protected readonly descriptionId = `vs-confirm-description-${nextId++}`

  constructor() {
    // The dialog lives in the CDK overlay, outside this component: a page that removes the component (with @if, once
    // its command succeeded) must not leave the dialog on screen.
    inject(DestroyRef).onDestroy(() => {
      this.hide()
    })
    effect(() => {
      const open = this.open()
      untracked(() => {
        if (open) this.show()
        else this.hide()
      })
    })
  }

  protected dismiss(): void {
    if (this.pending()) return
    this.hide()
    this.closed.emit()
  }

  private show(): void {
    if (this.ref) return
    const ref = this.dialog.open(this.panel(), {
      role: 'alertdialog',
      ariaLabelledBy: this.titleId,
      ariaDescribedBy: this.descriptionId,
      ariaModal: true,
      autoFocus: 'first-tabbable',
      restoreFocus: true,
      disableClose: true,
      backdropClass: 'vs-dialog-backdrop',
    })
    ref.keydownEvents.subscribe((event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        this.dismiss()
      }
    })
    ref.backdropClick.subscribe(() => {
      this.dismiss()
    })
    // Back closes every CDK dialog without asking the component, which would then hold on to a dialog that is gone.
    ref.closed.subscribe(() => {
      if (this.ref !== ref) return
      this.ref = undefined
      this.closed.emit()
    })
    this.ref = ref
  }

  private hide(): void {
    const ref = this.ref
    this.ref = undefined
    ref?.close()
  }
}

/** What a confirmation is about: `null` while closed. */
export class ConfirmTarget<T> {
  private readonly state = signal<T | null>(null)
  readonly target = this.state.asReadonly()
  readonly isOpen = () => this.state() !== null
  open = (next: T) => {
    this.state.set(next)
  }
  close = () => {
    this.state.set(null)
  }
}
