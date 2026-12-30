import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { RouterLink } from '@angular/router'
import { LucideArrowDown, LucideArrowUp, LucidePlus, LucideX } from '@lucide/angular'
import { type MenuItem, MenuService, type ModifierGroup } from '@vietstar/api-client/operations/menu'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { ChangedElsewhereAlert, ErrorAlert } from '../../../shared/ui/alerts'
import { Hint } from '../../../shared/ui/hint'
import { Panel } from '../../../shared/ui/page-header'
import { injectDraftBaseline, injectMenuCommand, MENU_ERRORS } from './menu-command'
import { MenuStatus } from './status-toggle'

/** The server's limit (SetItemModifierGroups): at most 10 groups per item. */
export const MAX_ITEM_GROUPS = 10

/** `ids` with the entry at `index` moved by `by` places (kept within the list). */
export function moved(ids: readonly string[], index: number, by: number): string[] {
  const target = Math.min(ids.length - 1, Math.max(0, index + by))
  const next = [...ids]
  const [id] = next.splice(index, 1)
  if (id !== undefined) next.splice(target, 0, id)
  return next
}

/** The modifier groups an item offers at the POS, in order (SetItemModifierGroups). */
@Component({
  selector: 'vs-item-modifier-groups',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    LucideArrowDown,
    LucideArrowUp,
    LucidePlus,
    LucideX,
    NzButtonModule,
    ChangedElsewhereAlert,
    ErrorAlert,
    Hint,
    Panel,
    MenuStatus,
  ],
  template: `
    <vs-panel title="Nhóm tùy chọn" description="Thu ngân chọn tùy chọn của món theo các nhóm này, theo thứ tự.">
      <div class="space-y-3 p-4">
        <vs-changed-elsewhere-alert [baseline]="baseline" />
        @if (save.mutation.error()) {
          <vs-error-alert [error]="save.mutation.error()" [overrides]="errorTexts" />
        }
        @if (draft().length === 0) {
          <p class="text-body-md text-muted">Món chưa có nhóm tùy chọn nào.</p>
        }
        <!-- Locked while saving: the saved answer replaces the draft, so a change made meanwhile would be lost. -->
        <fieldset class="space-y-3" [disabled]="saving()">
          <ol class="space-y-2" aria-label="Nhóm tùy chọn của món">
            @for (id of draft(); track id; let i = $index; let last = $last) {
              <li class="flex items-center justify-between gap-2 rounded-sm border border-border px-3 py-2">
                <span class="flex min-w-0 flex-wrap items-center gap-2">
                  <a class="text-primary hover:underline" [routerLink]="['/operations/menu/modifier-groups', id]">{{ name(id) }}</a>
                  @if (!isActive(id)) {
                    <vs-menu-status [active]="false" />
                  }
                </span>
                @if (canManage()) {
                  <span class="flex shrink-0 gap-1">
                    <button
                      nz-button
                      nzType="text"
                      nzSize="small"
                      type="button"
                      [disabled]="i === 0"
                      vsHint
                      [attr.aria-label]="'Đưa ' + name(id) + ' lên trước'"
                      (click)="draft.set(moved(draft(), i, -1))"
                    >
                      <svg lucideArrowUp class="size-4" aria-hidden="true"></svg>
                    </button>
                    <button
                      nz-button
                      nzType="text"
                      nzSize="small"
                      type="button"
                      [disabled]="last"
                      vsHint
                      [attr.aria-label]="'Đưa ' + name(id) + ' xuống sau'"
                      (click)="draft.set(moved(draft(), i, 1))"
                    >
                      <svg lucideArrowDown class="size-4" aria-hidden="true"></svg>
                    </button>
                    <button
                      nz-button
                      nzType="text"
                      nzSize="small"
                      type="button"
                      vsHint
                      [attr.aria-label]="'Bỏ nhóm ' + name(id)"
                      (click)="remove(id)"
                    >
                      <svg lucideX class="size-4" aria-hidden="true"></svg>
                    </button>
                  </span>
                }
              </li>
            }
          </ol>
          @if (canManage() && draft().length < maxGroups) {
            <div class="flex flex-wrap items-end gap-2">
              <span class="flex min-w-0 flex-1 flex-col gap-1.5">
                <label for="item-group-add" class="text-label-lg text-foreground">Nhóm tùy chọn để thêm</label>
                <select
                  id="item-group-add"
                  name="group"
                  class="vs-native-select w-full"
                  [ngModel]="adding()"
                  (ngModelChange)="adding.set($event)"
                >
                  <option value="">Chọn nhóm</option>
                  @for (group of available(); track group.id) {
                    <option [value]="group.id">{{ group.name }}</option>
                  }
                </select>
              </span>
              <button nz-button type="button" [disabled]="!adding()" (click)="add()">
                <svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm nhóm
              </button>
            </div>
          }
        </fieldset>
      </div>
      @if (canManage()) {
        <div class="flex justify-end border-t border-border bg-surface-subtle px-4 py-3">
          <button nz-button nzType="primary" type="button" [disabled]="!dirty()" [nzLoading]="saving()" (click)="send()">
            Lưu nhóm tùy chọn
          </button>
        </div>
      }
    </vs-panel>
  `,
})
export class ItemModifierGroups {
  readonly item = input.required<MenuItem>()
  readonly groups = input.required<readonly ModifierGroup[]>()
  readonly canManage = input(false)
  protected readonly errorTexts = MENU_ERRORS
  protected readonly maxGroups = MAX_ITEM_GROUPS
  protected readonly moved = moved
  protected readonly save = injectMenuCommand(MenuService.method.setItemModifierGroups)
  protected readonly draft = signal<string[]>([])
  protected readonly saving = signal(false)
  protected readonly adding = signal('')
  protected readonly baseline = injectDraftBaseline(this.draft, () => ({
    values: this.item().modifierGroupIds,
    version: this.item().version,
  }))
  private readonly byId = computed(() => new Map(this.groups().map((group) => [group.id, group])))
  /** Active groups the item does not offer yet. */
  protected readonly available = computed(() => this.groups().filter((group) => group.active && !this.draft().includes(group.id)))
  protected readonly dirty = this.baseline.dirty

  protected name(id: string): string {
    return this.byId().get(id)?.name ?? 'Nhóm không còn tồn tại'
  }

  protected isActive(id: string): boolean {
    return this.byId().get(id)?.active ?? false
  }

  protected add(): void {
    const id = this.adding()
    if (id && !this.draft().includes(id)) this.draft.set([...this.draft(), id])
    this.adding.set('')
  }

  protected remove(id: string): void {
    this.draft.update((ids) => ids.filter((other) => other !== id))
  }

  protected async send(): Promise<void> {
    if (this.saving()) return
    const item = this.item()
    this.saving.set(true)
    try {
      const input = { itemId: item.id, groupIds: this.draft(), expectedVersion: this.baseline.version() }
      const response = await this.save.run(input, 'Đã lưu nhóm tùy chọn của món.')
      if (response?.item) this.baseline.accept(response.item.modifierGroupIds, response.item.version)
    } finally {
      this.saving.set(false)
    }
  }
}
