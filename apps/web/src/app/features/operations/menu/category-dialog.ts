import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Code } from '@connectrpc/connect'
import { type MenuCategory, MenuService } from '@vietstar/api-client/operations/menu'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { ChangedElsewhereAlert, ErrorAlert } from '../../../shared/ui/alerts'
import { Dialog } from '../../../shared/ui/dialog'
import { describedBy, FormFieldFrame } from '../../../shared/ui/form-field'
import { textError } from '../shared/validation'
import { injectDraftBaseline, injectMenuCommand, MENU_ERRORS } from './menu-command'

/** The category commands of the menu page. */
export function injectCategoryCommands() {
  return {
    create: injectMenuCommand(MenuService.method.createMenuCategory),
    update: injectMenuCommand(MenuService.method.updateMenuCategory),
  }
}

export type CategoryCommands = ReturnType<typeof injectCategoryCommands>

const CREATE_ERRORS: Partial<Record<Code, string>> = {
  ...MENU_ERRORS,
  [Code.FailedPrecondition]: 'Danh mục đã dùng hết vị trí (tối đa 1000). Hãy đổi vị trí một danh mục trước khi thêm mới.',
}

interface CategoryDraft {
  name: string
  position: string
}

/** The problems of a category draft: a name of at most 60 characters and, when editing, a position from 1 to 1000. */
export function categoryErrors(draft: CategoryDraft, editing: boolean): Record<string, string> {
  const errors: Record<string, string> = {}
  const name = textError(draft.name, 60)
  if (name) errors['name'] = name
  const position = /^\d{1,4}$/.test(draft.position.trim()) ? Number(draft.position.trim()) : 0
  if (editing && (position < 1 || position > 1000)) errors['position'] = 'Nhập số từ 1 đến 1000.'
  return errors
}

/**
 * Adding a category (CreateMenuCategory, placed last) or renaming and moving one (UpdateMenuCategory). Rendered while
 * open; `closed` asks the page to remove it, after a save or when the user closes it.
 */
@Component({
  selector: 'vs-category-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, NzButtonModule, NzInputModule, ChangedElsewhereAlert, ErrorAlert, Dialog, FormFieldFrame],
  template: `
    <vs-dialog
      #dialog
      [open]="true"
      [title]="editing() ? 'Sửa danh mục' : 'Thêm danh mục'"
      [description]="editing() ? 'Danh mục có thứ tự nhỏ hơn đứng trước trong thực đơn và tại POS.' : 'Danh mục mới đứng cuối thực đơn.'"
      [busy]="saving()"
      (closed)="closed.emit()"
    >
      <form id="category-form" novalidate (submit)="$event.preventDefault(); save()" class="space-y-4">
        <vs-changed-elsewhere-alert [baseline]="baseline" />
        @if (command().mutation.error()) {
          <vs-error-alert [error]="command().mutation.error()" [overrides]="errorTexts()" />
        }
        @if (unavailable()) {
          <p class="text-body-sm text-error" role="alert">Chưa đọc lại được danh mục này. Đóng hộp thoại, tải lại trang rồi sửa lại.</p>
        }
        <!-- Locked while saving: the dialog closes on success, over anything typed meanwhile. -->
        <fieldset class="space-y-4" [disabled]="saving()">
          <vs-form-field label="Tên danh mục" for="category-name" [required]="true" [error]="shown()['name']">
            <input
              nz-input
              id="category-name"
              name="name"
              autocomplete="off"
              maxlength="60"
              [ngModel]="draft().name"
              (ngModelChange)="draft.set({ name: $event, position: draft().position })"
              [attr.aria-invalid]="!!shown()['name']"
              [attr.aria-describedby]="describedBy('category-name', shown()['name'])"
            />
          </vs-form-field>
          @if (editing()) {
            <vs-form-field label="Thứ tự" for="category-position" [required]="true" [error]="shown()['position']">
              <input
                nz-input
                id="category-position"
                name="position"
                inputmode="numeric"
                autocomplete="off"
                class="w-32 tabular-nums"
                [ngModel]="draft().position"
                (ngModelChange)="draft.set({ name: draft().name, position: $event })"
                [attr.aria-invalid]="!!shown()['position']"
                [attr.aria-describedby]="describedBy('category-position', shown()['position'])"
              />
            </vs-form-field>
          }
        </fieldset>
      </form>
      <ng-container vsDialogActions>
        <button nz-button type="button" (click)="dialog.close()">Hủy</button>
        <button nz-button nzType="primary" type="submit" form="category-form" [disabled]="unavailable()" [nzLoading]="saving()">
          {{ editing() ? 'Lưu thay đổi' : 'Thêm danh mục' }}
        </button>
      </ng-container>
    </vs-dialog>
  `,
})
export class CategoryDialog {
  /** The id of the category edited; null when adding one. It sets the mode, whatever the menu holds meanwhile. */
  readonly categoryId = input<string | null>(null)
  /** The category edited, as the menu has it now; absent when adding, or while the menu cannot be read. */
  readonly category = input<MenuCategory>()
  readonly closed = output()
  protected readonly describedBy = describedBy
  /** Adding refuses a category once position 1000, the last one an edit can reach, is taken. */
  protected readonly errorTexts = computed(() => (this.editing() ? MENU_ERRORS : CREATE_ERRORS))
  /** The page's commands: their idempotency keys outlive the dialog, so a retry from a reopened dialog keeps its key. */
  readonly commands = input.required<CategoryCommands>()
  protected readonly editing = computed(() => this.categoryId() !== null)
  /** Editing without the record (the menu failed to load again): an update is not sent, and never becomes a create. */
  protected readonly unavailable = computed(() => this.editing() && !this.category())
  protected readonly command = computed(() => (this.editing() ? this.commands().update : this.commands().create))
  protected readonly draft = signal<CategoryDraft>({ name: '', position: '' })
  protected readonly saving = signal(false)
  protected readonly baseline = injectDraftBaseline(this.draft, () => {
    const category = this.category()
    return category && { values: { name: category.name, position: String(category.position) }, version: category.version }
  })
  private readonly submitted = signal(false)
  private readonly errors = computed(() => categoryErrors(this.draft(), this.editing()))
  protected readonly shown = computed(() => (this.submitted() ? this.errors() : {}))

  protected async save(): Promise<void> {
    this.submitted.set(true)
    if (Object.keys(this.errors()).length > 0 || this.saving() || this.unavailable()) return
    const draft = this.draft()
    const categoryId = this.categoryId()
    this.saving.set(true)
    try {
      const saved =
        categoryId === null
          ? await this.commands().create.run({ name: draft.name.trim() }, 'Đã thêm danh mục.')
          : await this.commands().update.run(
              {
                categoryId,
                name: draft.name.trim(),
                position: Number(draft.position.trim()),
                expectedVersion: this.baseline.version(),
              },
              'Đã lưu danh mục.',
            )
      if (saved) this.closed.emit()
    } finally {
      this.saving.set(false)
    }
  }
}
