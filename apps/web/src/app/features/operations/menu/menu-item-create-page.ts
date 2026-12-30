import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core'
import { Router, RouterLink } from '@angular/router'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzCheckboxModule } from 'ng-zorro-antd/checkbox'
import { TakenValue } from '../../../core/forms/taken-value'
import { askBeforeLeavingEntry } from '../../../core/forms/unsaved-changes'
import { injectQuery } from '../../../core/query/query'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { injectFocusMistake } from '../../../shared/ui/focus-mistake'
import { BackLink } from '../../../shared/ui/back-link'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { PanelPlaceholder } from '../../../shared/ui/panel-placeholder'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { injectMenuCommand, MENU_ERRORS, NAME_TAKEN } from './menu-command'
import { type ItemDraft, MenuItemFields, menuItemErrors } from './menu-item-fields'
import { rowChanges } from './priced-rows'

export { menuItemErrors } from './menu-item-fields'

/** Adds an item to the company menu (CreateMenuItem): a category, a name and one to ten sizes with default prices. */
@Component({
  selector: 'vs-menu-item-create-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    NzButtonModule,
    NzCheckboxModule,
    ErrorAlert,
    BackLink,
    PageHeader,
    Panel,
    PanelPlaceholder,
    QueryState,
    EmptyState,
    MenuItemFields,
  ],
  template: `
    <vs-back-link to="/operations/menu" label="Thực đơn" />
    <vs-page-header
      title="Thêm món"
      description="Món thuộc thực đơn chung. Món bán được tại chi nhánh khi mọi cỡ đã có công thức. Tên, cỡ và giá sửa được tại trang của món."
    />
    <vs-query-state [query]="menu" [loading]="shape" loadingLabel="Đang tải danh mục…">
      <ng-template>
        @if (categories().length === 0) {
          <vs-empty-state title="Chưa có danh mục nào" description="Thêm danh mục tại trang Thực đơn trước khi thêm món." />
        } @else {
          <vs-panel title="Thông tin món" class="max-w-3xl">
            <form novalidate (submit)="$event.preventDefault(); save()">
              <fieldset class="min-w-0 space-y-4 p-4" [disabled]="saving()">
                @if (create.mutation.error()) {
                  <vs-error-alert [error]="create.mutation.error()" [overrides]="errorTexts" />
                }
                <vs-menu-item-fields [categories]="categories()" [named]="!single()" [errors]="shown()" [(draft)]="draft">
                  <label nz-checkbox [nzDisabled]="saving()" [nzChecked]="single()" (nzCheckedChange)="setSingle($event)"
                    >Món chỉ có một cỡ</label
                  >
                </vs-menu-item-fields>
              </fieldset>
              <div class="flex justify-end gap-2 border-t border-border bg-surface-subtle px-4 py-3">
                <a nz-button routerLink="/operations/menu">Hủy</a>
                <button nz-button nzType="primary" type="submit" [nzLoading]="saving()">Thêm món</button>
              </div>
            </form>
          </vs-panel>
        }
      </ng-template>
    </vs-query-state>
    <ng-template #shape><vs-panel-placeholder class="max-w-3xl" [fields]="4" layout="sm:grid-cols-2" /></ng-template>
  `,
})
export class MenuItemCreatePage {
  private readonly router = inject(Router)
  protected readonly errorTexts = MENU_ERRORS
  protected readonly menu = injectQuery(() => ({ method: MenuService.method.getMenu, input: {} }))
  protected readonly categories = computed(() =>
    (this.menu.data()?.categories ?? []).filter((c) => c.active).toSorted((a, b) => a.position - b.position),
  )
  protected readonly create = injectMenuCommand(MenuService.method.createMenuItem)
  protected readonly saving = signal(false)

  protected readonly single = signal(false)
  protected readonly draft = signal<ItemDraft>({
    category: '',
    name: '',
    sizes: [
      { key: 0, name: 'M', price: '', active: true },
      { key: 1, name: 'L', price: '', active: true },
    ],
  })
  private readonly entry = askBeforeLeavingEntry(() => ({ single: this.single(), draft: this.draft() }))
  private readonly submitted = signal(false)
  private readonly errors = computed(() => menuItemErrors({ ...this.draft(), single: this.single() }))
  private readonly focusMistake = injectFocusMistake()
  private readonly nameTaken = new TakenValue(() => this.draft().name, NAME_TAKEN)
  /** Errors show once the user tried to save. */
  protected readonly shown = computed<Record<string, string>>(() => {
    const taken = this.nameTaken.error()
    return { ...(taken && { name: taken }), ...(this.submitted() && this.errors()) }
  })

  protected setSingle(single: boolean): void {
    this.single.set(single)
    if (single) this.draft.update((draft) => ({ ...draft, sizes: draft.sizes.slice(0, 1).map((size) => ({ ...size, name: '' })) }))
  }

  protected async save(): Promise<void> {
    this.submitted.set(true)
    if (this.saving()) return
    if (Object.keys(this.errors()).length > 0) {
      this.focusMistake()
      return
    }
    const draft = this.draft()
    const single = this.single()
    const input = {
      categoryId: draft.category,
      name: draft.name.trim(),
      variants: rowChanges(draft.sizes, !single).map(({ name, priceVnd }) => ({ name, priceVnd })),
    }
    this.saving.set(true)
    try {
      const created = await this.create.run(input, 'Đã thêm món vào thực đơn.')
      this.nameTaken.settle(this.create.mutation, draft.name)
      if (created) {
        this.entry.saved({ single, draft })
        await this.router.navigate(['/operations/menu'])
      }
    } finally {
      this.saving.set(false)
    }
    this.focusMistake()
  }
}
