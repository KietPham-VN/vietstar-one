import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core'
import { RouterLink } from '@angular/router'
import { type MenuItem, MenuService } from '@vietstar/api-client/operations/menu'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { P } from '../../../core/identity/permissions'
import { TakenValue } from '../../../core/forms/taken-value'
import { injectQuery } from '../../../core/query/query'
import { showRecordName } from '../../../core/routing/record-name'
import { CurrentUser } from '../../../core/session/current-user'
import { ChangedElsewhereAlert, ErrorAlert } from '../../../shared/ui/alerts'
import { injectFocusMistake } from '../../../shared/ui/focus-mistake'
import { BackLink } from '../../../shared/ui/back-link'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { PanelPlaceholder } from '../../../shared/ui/panel-placeholder'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { ItemModifierGroups } from './item-modifier-groups'
import { injectDraftBaseline, injectMenuCommand, MENU_ERRORS, NAME_TAKEN } from './menu-command'
import { type ItemDraft, MenuItemFields, menuItemErrors } from './menu-item-fields'
import { rowChanges, rowsFrom } from './priced-rows'
import { MenuStatus, StatusToggle } from './status-toggle'

/** The draft of a saved item. */
function draftOf(item: MenuItem): ItemDraft {
  return { category: item.categoryId, name: item.name, sizes: rowsFrom(item.variants) }
}

/** The problems of an item edit: those of any item draft, and at least one size left on sale. */
export function itemEditErrors(draft: ItemDraft): Record<string, string> {
  const single = draft.sizes.length === 1 && draft.sizes[0]?.name.trim() === ''
  const errors = menuItemErrors({ ...draft, single })
  return draft.sizes.some((size) => size.active) ? errors : { ...errors, sizes: 'Giữ ít nhất một cỡ đang bán.' }
}

/**
 * One item of the company menu (US-POS-007): its category, name and sizes with default prices (UpdateMenuItem), its
 * status (SetMenuItemActive) and its modifier groups (SetItemModifierGroups). A size or an item is deactivated, never
 * deleted; lines already sold keep their names and prices. Without `operations.menu.manage` the page is read-only.
 */
@Component({
  selector: 'vs-menu-item-edit-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    NzButtonModule,
    ChangedElsewhereAlert,
    ErrorAlert,
    BackLink,
    PageHeader,
    Panel,
    PanelPlaceholder,
    QueryState,
    EmptyState,
    ItemModifierGroups,
    MenuItemFields,
    MenuStatus,
    StatusToggle,
  ],
  template: `
    <vs-back-link to="/operations/menu" label="Thực đơn" />
    <vs-page-header
      [title]="item()?.name ?? 'Chi tiết món'"
      description="Món thuộc thực đơn chung. Giá mặc định áp dụng ở chi nhánh chưa đặt giá riêng; món đã bán giữ tên và giá lúc bán."
    >
      @if (item(); as item) {
        <vs-menu-status vsMeta [active]="item.active" />
      }
    </vs-page-header>
    <vs-query-state [query]="menu" [loading]="shape" loadingLabel="Đang tải món…">
      <ng-template>
        @if (item(); as item) {
          <div class="grid items-start gap-4 lg:grid-cols-[1fr_360px]">
            <vs-panel title="Thông tin món">
              <form novalidate (submit)="$event.preventDefault(); save(item)">
                <fieldset class="space-y-4 p-4" [disabled]="!canManage() || saving()">
                  <legend class="sr-only">Thông tin món</legend>
                  <vs-changed-elsewhere-alert [baseline]="baseline" />
                  @if (update.mutation.error()) {
                    <vs-error-alert [error]="update.mutation.error()" [overrides]="errorTexts" />
                  }
                  <vs-menu-item-fields
                    [categories]="categories()"
                    [optionalAlone]="true"
                    [disabled]="!canManage() || saving()"
                    [errors]="shown()"
                    [(draft)]="draft"
                  />
                  @if (shown()['sizes']; as sizesError) {
                    <p class="text-body-sm text-error" role="alert">{{ sizesError }}</p>
                  }
                </fieldset>
                @if (canManage()) {
                  <div class="flex justify-end gap-2 border-t border-border bg-surface-subtle px-4 py-3">
                    <a nz-button routerLink="/operations/menu">Hủy</a>
                    <button nz-button nzType="primary" type="submit" [disabled]="!dirty()" [nzLoading]="saving()">Lưu thay đổi</button>
                  </div>
                }
              </form>
            </vs-panel>
            <div class="space-y-4">
              @if (canManage()) {
                <vs-panel title="Trạng thái">
                  <div class="space-y-3 p-4">
                    <p class="text-body-md text-muted">
                      {{
                        item.active
                          ? 'Ngừng bán thì món rời khỏi POS của mọi chi nhánh. Đơn đã bán vẫn giữ tên món.'
                          : 'Món đang ngừng bán ở mọi chi nhánh.'
                      }}
                    </p>
                    <vs-status-toggle
                      [active]="item.active"
                      [subject]="'món ' + item.name"
                      stopping="Món rời khỏi POS của mọi chi nhánh. Đơn đã bán giữ nguyên; có thể bán lại sau."
                      resuming="Món trở lại POS của các chi nhánh đang bán món này."
                      [state]="setActive.mutation"
                      [apply]="applyStatus"
                    />
                  </div>
                </vs-panel>
              }
              <vs-item-modifier-groups [item]="item" [groups]="groups()" [canManage]="canManage()" />
            </div>
          </div>
        } @else {
          <vs-empty-state title="Không tìm thấy món" description="Món này không có trong thực đơn chung." />
        }
      </ng-template>
    </vs-query-state>
    <ng-template #shape>
      <div class="grid items-start gap-4 lg:grid-cols-[1fr_360px]">
        <vs-panel-placeholder [fields]="4" layout="sm:grid-cols-2" />
        <div class="space-y-4">
          @if (canManage()) {
            <vs-panel-placeholder [fields]="1" />
          }
          <vs-panel-placeholder />
        </div>
      </div>
    </ng-template>
  `,
})
export class MenuItemEditPage {
  private readonly currentUser = inject(CurrentUser)
  readonly itemId = input.required<string>()
  protected readonly errorTexts = MENU_ERRORS
  protected readonly canManage = computed(() => this.currentUser.can(P.menuManage))
  protected readonly menu = injectQuery(() => ({ method: MenuService.method.getMenu, input: {} }))
  protected readonly item = computed(() => this.menu.data()?.items.find((item) => item.id === this.itemId()))
  protected readonly groups = computed(() => this.menu.data()?.modifierGroups ?? [])
  /** Active categories, and the item's own even when it is no longer active. */
  protected readonly categories = computed(() =>
    (this.menu.data()?.categories ?? [])
      .filter((category) => category.active || category.id === this.item()?.categoryId)
      .toSorted((a, b) => a.position - b.position),
  )
  protected readonly update = injectMenuCommand(MenuService.method.updateMenuItem)
  protected readonly setActive = injectMenuCommand(MenuService.method.setMenuItemActive)

  protected readonly draft = signal<ItemDraft>({ category: '', name: '', sizes: [] })
  protected readonly saving = signal(false)
  protected readonly baseline = injectDraftBaseline(this.draft, () => {
    const item = this.item()
    return item && { values: draftOf(item), version: item.version }
  })
  private readonly submitted = signal(false)
  private readonly errors = computed(() => itemEditErrors(this.draft()))
  private readonly focusMistake = injectFocusMistake()
  private readonly nameTaken = new TakenValue(() => this.draft().name, NAME_TAKEN)
  protected readonly shown = computed<Record<string, string>>(() => {
    const taken = this.nameTaken.error()
    return { ...(taken && { name: taken }), ...(this.submitted() && this.errors()) }
  })
  /** Against the values last accepted: the item shown may be stale when the read after a save failed. */
  protected readonly dirty = this.baseline.dirty

  constructor() {
    showRecordName(() => this.item()?.name)
  }

  protected readonly applyStatus = async (active: boolean): Promise<boolean> => {
    const item = this.item()
    if (!item) return false
    const done = active ? 'Đã bán lại món.' : 'Đã ngừng bán món.'
    return !!(await this.setActive.run({ itemId: item.id, active, expectedVersion: item.version }, done))
  }

  protected async save(item: MenuItem): Promise<void> {
    this.submitted.set(true)
    if (this.saving()) return
    if (Object.keys(this.errors()).length > 0) {
      this.focusMistake()
      return
    }
    const draft = this.draft()
    const input = {
      itemId: item.id,
      categoryId: draft.category,
      name: draft.name.trim(),
      variants: rowChanges(draft.sizes),
      expectedVersion: this.baseline.version(),
    }
    this.saving.set(true)
    try {
      const response = await this.update.run(input, 'Đã lưu món.')
      if (response?.item) {
        this.baseline.accept(draftOf(response.item), response.item.version)
        this.submitted.set(false)
      } else {
        this.nameTaken.claim(this.update.mutation)
      }
    } finally {
      this.saving.set(false)
    }
    this.focusMistake()
  }
}
