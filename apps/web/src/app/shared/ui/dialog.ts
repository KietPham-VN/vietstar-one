import { Dialog as CdkDialog, type DialogRef } from '@angular/cdk/dialog'
import { Overlay } from '@angular/cdk/overlay'
import { Location } from '@angular/common'
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  input,
  output,
  type TemplateRef,
  untracked,
  viewChild,
} from '@angular/core'

let nextId = 0

/**
 * A modal dialog for a form or a step that is not a confirmation (`ConfirmDialog` is the `alertdialog` for those):
 * a titled panel with projected content and `[vsDialogActions]`, on the CDK dialog for focus trapping, `Escape` and
 * focus restoration. While `busy` (a command is running) it cannot be closed, so a request is never left without its
 * result. `scope` is a class for the panel: the overlay sits outside the page, so a POS dialog passes `vs-pos` to get
 * the POS scale.
 */
@Component({
  selector: 'vs-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[attr.title]': 'null' },
  template: `
    <ng-template #panel>
      <div
        class="flex flex-col overflow-hidden bg-surface shadow-overlay"
        [class]="
          sheet() ? 'h-(--vs-visual-height,100dvh) w-screen' : 'max-h-[calc(100svh-2rem)] rounded-md border border-border ' + width()
        "
      >
        <div class="border-b border-border px-dialog py-4">
          <h2 [id]="titleId" class="text-headline-sm text-foreground">{{ title() }}</h2>
          @if (description()) {
            <p class="mt-1 text-body-sm text-muted">{{ description() }}</p>
          }
        </div>
        <div class="min-h-0 flex-1 overflow-y-auto px-dialog py-4"><ng-content /></div>
        <div class="flex flex-wrap justify-end gap-actions border-t border-border px-dialog py-bar empty:hidden">
          <ng-content select="[vsDialogActions]" />
        </div>
      </div>
    </ng-template>
  `,
})
export class Dialog {
  private readonly dialog = inject(CdkDialog)
  private readonly overlay = inject(Overlay)
  private readonly location = inject(Location)
  private readonly panel = viewChild.required<TemplateRef<unknown>>('panel')
  private ref: DialogRef | undefined

  readonly open = input.required<boolean>()
  readonly title = input.required<string>()
  readonly description = input<string>()
  /** A width class for the panel. */
  readonly width = input('w-[min(32rem,calc(100vw-2rem))]')
  readonly scope = input<string>()
  readonly busy = input(false)
  /** Fills the screen from the top, following the height the virtual keyboard leaves. */
  readonly sheet = input(false)
  /** What gets focus on opening: the first focusable element, or a CSS selector (an action the user most likely takes). */
  readonly autoFocus = input('first-tabbable')
  /** The user closed the dialog (Escape, the backdrop, or the caller's own close button through `close`). */
  readonly closed = output()

  protected readonly titleId = `vs-dialog-title-${nextId++}`

  constructor() {
    effect(() => {
      const open = this.open()
      untracked(() => {
        if (open) this.show()
        else this.hide()
      })
    })
    // A window resized or turned past the phone width moves an open dialog, form and all.
    effect(() => {
      const position = this.position(this.sheet())
      untracked(() => this.ref?.overlayRef.updatePositionStrategy(position))
    })
    // The overlay lives outside the page: take it down with its owner (a page left or reloaded), busy or not.
    inject(DestroyRef).onDestroy(() => {
      this.hide()
    })
  }

  /** Closes the dialog unless a command is running. */
  close(): void {
    if (this.busy()) return
    this.hide()
    this.closed.emit()
  }

  private show(): void {
    if (this.ref) return
    const ref = this.dialog.open(this.panel(), {
      role: 'dialog',
      ariaLabelledBy: this.titleId,
      ariaModal: true,
      autoFocus: this.autoFocus(),
      restoreFocus: true,
      disableClose: true,
      closeOnNavigation: false,
      panelClass: this.scope() ?? [],
      backdropClass: 'vs-dialog-backdrop',
      positionStrategy: this.position(this.sheet()),
    })
    ref.keydownEvents.subscribe((event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        this.close()
      }
    })
    ref.backdropClick.subscribe(() => {
      this.close()
    })
    // Back closes the dialog the way Escape does: not while a command is running, which CDK itself would not ask.
    const back = this.location.subscribe(() => {
      this.close()
    })
    ref.closed.subscribe(() => {
      back.unsubscribe()
    })
    this.ref = ref
  }

  private position(sheet: boolean) {
    const global = this.overlay.position().global()
    return sheet ? global.top('0').left('0') : global.centerHorizontally().centerVertically()
  }

  private hide(): void {
    const ref = this.ref
    this.ref = undefined
    ref?.close()
  }
}
