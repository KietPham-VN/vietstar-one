import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core'
import { RouterLink } from '@angular/router'
import { LucidePlus } from '@lucide/angular'
import { type MenuCategory, MenuService } from '@vietstar/api-client/operations/menu'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { P } from '../../../core/identity/permissions'
import { injectQuery } from '../../../core/query/query'
import { CurrentUser } from '../../../core/session/current-user'
import { Can } from '../../../shared/ui/can'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { BranchMenuShortcut } from './branch-menu-shortcut'
import { CategoryDialog, injectCategoryCommands } from './category-dialog'
import { CategoryItems } from './category-items'
import { injectMenuCommand } from './menu-command'
import { ModifierGroupsPanel } from './modifier-groups-panel'
import { MenuStatus, StatusToggle } from './status-toggle'

/**
 * The company menu: its categories in order (GetMenu), each with its items, sizes and default prices a page at a time
 * (ListMenuItems), then the modifier groups (ListModifierGroups). Inactive records stay listed with their status;
 * nothing is deleted. Editing needs `operations.menu.manage`.
 */
@Component({
  selector: 'vs-menu-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    LucidePlus,
    NzButtonModule,
    Can,
    PageHeader,
    QueryState,
    EmptyState,
    BranchMenuShortcut,
    CategoryDialog,
    CategoryItems,
    MenuStatus,
    ModifierGroupsPanel,
    StatusToggle,
  ],
  template: `
    <vs-page-header title="Thực đơn" description="Thực đơn chung của chuỗi. Mỗi chi nhánh có món bán và giá riêng.">
      <ng-container vsActions>
        <button *vsCan="P.menuManage" nz-button type="button" (click)="openCategory(null)">
          <svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm danh mục
        </button>
        <a *vsCan="P.menuManage" nz-button routerLink="/operations/menu/modifier-groups/new"
          ><svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm nhóm tùy chọn</a
        >
        <a *vsCan="P.menuManage" nz-button nzType="primary" routerLink="/operations/menu/items/new"
          ><svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm món</a
        >
      </ng-container>
    </vs-page-header>
    <vs-branch-menu-shortcut *vsCan="P.branchesRead" class="mb-4" />
    <vs-query-state [query]="menu" [skeleton]="{ columns: 4 }">
      <ng-template>
        @if (groups().length === 0) {
          <vs-empty-state title="Chưa có danh mục nào" description="Thêm danh mục (ví dụ Cà phê), rồi thêm món vào danh mục." />
        }
        <div class="space-y-4">
          @for (group of groups(); track group.category.id) {
            <section
              class="overflow-hidden rounded-md border border-border bg-surface"
              [attr.aria-labelledby]="'category-' + group.category.id"
            >
              <div class="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
                <div class="flex flex-wrap items-center gap-2">
                  <h2 [id]="'category-' + group.category.id" class="text-headline-sm text-foreground">{{ group.category.name }}</h2>
                  @if (!group.category.active) {
                    <vs-menu-status [active]="false" />
                  }
                  <span class="text-body-sm text-muted">Thứ tự {{ group.category.position }}</span>
                </div>
                @if (canManage()) {
                  <div class="flex flex-wrap gap-2">
                    <button nz-button nzSize="small" type="button" (click)="openCategory(group.category.id)">
                      Sửa<span class="sr-only"> danh mục {{ group.category.name }}</span>
                    </button>
                    <vs-status-toggle
                      [active]="group.category.active"
                      [subject]="'danh mục ' + group.category.name"
                      stopping="Món của danh mục không còn hiện tại POS của các chi nhánh. Có thể bán lại sau."
                      resuming="Danh mục và món đang bán của nó hiện lại tại POS."
                      [state]="setCategoryActive.mutation"
                      [apply]="categoryStatus(group.category)"
                    />
                  </div>
                }
              </div>
              <vs-category-items [categoryId]="group.category.id" [categoryName]="group.category.name" />
            </section>
          }
          <vs-modifier-groups-panel />
        </div>
      </ng-template>
    </vs-query-state>

    @if (categoryTarget()) {
      <vs-category-dialog
        [categoryId]="categoryTarget()?.id ?? null"
        [category]="editedCategory()"
        [commands]="categoryCommands"
        (closed)="categoryTarget.set(null)"
      />
    }
  `,
})
export class MenuPage {
  private readonly currentUser = inject(CurrentUser)
  protected readonly P = P
  protected readonly canManage = computed(() => this.currentUser.can(P.menuManage))
  protected readonly menu = injectQuery(() => ({ method: MenuService.method.getMenu, input: {} }))
  protected readonly categoryCommands = injectCategoryCommands()
  protected readonly setCategoryActive = injectMenuCommand(MenuService.method.setMenuCategoryActive)
  /** The category dialog while open: `id` is the category edited, null when adding one. */
  protected readonly categoryTarget = signal<{ id: string | null } | null>(null)
  protected readonly editedCategory = computed(() => {
    const id = this.categoryTarget()?.id
    // Not the category as it was before a read that failed: a change starts from what the server has.
    return id && !this.menu.isOutdated() ? this.menu.data()?.categories.find((category) => category.id === id) : undefined
  })

  /** The categories in order; each pages through its own items. */
  protected readonly groups = computed(() =>
    (this.menu.data()?.categories ?? []).toSorted((a, b) => a.position - b.position).map((category) => ({ category })),
  )

  protected openCategory(id: string | null): void {
    this.categoryCommands.create.mutation.reset()
    this.categoryCommands.update.mutation.reset()
    this.categoryTarget.set({ id })
  }

  protected categoryStatus(category: MenuCategory): (active: boolean) => Promise<boolean> {
    return async (active) => {
      const input = { categoryId: category.id, active, expectedVersion: category.version }
      return !!(await this.setCategoryActive.run(input, active ? 'Đã bán lại danh mục.' : 'Đã ngừng bán danh mục.'))
    }
  }
}
