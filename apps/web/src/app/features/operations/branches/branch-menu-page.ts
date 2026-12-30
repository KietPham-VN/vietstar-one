import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core'
import { RouterLink } from '@angular/router'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { permissionLabel } from '../../../core/identity/labels'
import { P, type PermissionCode } from '../../../core/identity/permissions'
import { CurrentUser } from '../../../core/session/current-user'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState, PermissionDeniedState } from '../../../shared/ui/states'
import { BranchModifiersPanel } from '../menu/branch-modifiers-panel'
import { injectBranches } from '../shared/operations-data'
import { BranchMenuItems } from './branch-menu-items'

/**
 * A branch's own menu values (US-POS-009, 010): the items it sells with the price in force per size, its own prices,
 * sold-out marks on items and modifiers, and unlisting an item, each list a page at a time. Reading needs
 * `operations.menu.read` at the branch; changes need `operations.branch_menu.manage` there.
 */
@Component({
  selector: 'vs-branch-menu-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, NzButtonModule, PageHeader, QueryState, EmptyState, PermissionDeniedState, BranchMenuItems, BranchModifiersPanel],
  template: `
    <vs-query-state [query]="branches.query">
      <ng-template>
        @if (branch(); as branch) {
          @if (!canRead()) {
            <vs-permission-denied-state [needed]="menuRead" />
          } @else {
            <vs-page-header
              [title]="'Thực đơn chi nhánh ' + branch.code"
              description="Giá bán là giá riêng của chi nhánh nếu có, nếu không là giá mặc định. Món hết hàng vẫn hiện tại POS nhưng không thêm được vào đơn."
            >
              <a vsActions nz-button [routerLink]="['/operations/branches', branch.code]">Về chi nhánh</a>
            </vs-page-header>
            <div class="flex flex-col gap-4">
              <vs-branch-menu-items [branchId]="branch.id" [canManage]="canManage()" />
              <vs-branch-modifiers-panel [branchId]="branch.id" [canManage]="canManage()" />
            </div>
          }
        } @else {
          <vs-empty-state title="Không tìm thấy chi nhánh" description="Chi nhánh này không tồn tại hoặc bạn không có quyền xem." />
        }
      </ng-template>
    </vs-query-state>
  `,
})
export class BranchMenuPage {
  private readonly currentUser = inject(CurrentUser)
  readonly code = input.required<string>()
  protected readonly menuRead = permissionLabel(P.menuRead)
  protected readonly branches = injectBranches()
  protected readonly branch = computed(() => this.branches.branches().find((branch) => branch.code === this.code()))
  /** Per-branch checks (ADR 0014): what the user holds at this branch. */
  protected readonly canRead = computed(() => this.holdsHere(P.menuRead))
  protected readonly canManage = computed(() => this.holdsHere(P.branchMenuManage))

  private holdsHere(code: PermissionCode): boolean {
    const branch = this.branch()
    return !!branch && this.currentUser.canAt(code, branch.id)
  }
}
