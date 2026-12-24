import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Router, RouterLink } from '@angular/router'
import { NzSelectModule } from 'ng-zorro-antd/select'
import { matchesOption } from '../../../core/format/search-text'
import { P, reaches } from '../../../core/identity/permissions'
import { CurrentUser } from '../../../core/session/current-user'
import { injectBranches } from '../shared/operations-data'

/**
 * From the company menu to what a branch sells: a link to the menu of the only branch the user may open, a searchable
 * picker over several, nothing without one. A branch menu opens for a user who reads branches and holds
 * `operations.menu.read` at that branch (`BranchMenuPage`), so render this only for `operations.branches.read`.
 */
@Component({
  selector: 'vs-branch-menu-shortcut',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, RouterLink, NzSelectModule],
  host: { class: 'block' },
  template: `
    @if (only(); as branch) {
      <a class="text-label-lg text-primary hover:underline" [routerLink]="['/operations/branches', branch.code, 'menu']">
        Thiết lập món bán theo chi nhánh<span class="sr-only"> {{ branch.code }} · {{ branch.name }}</span>
      </a>
    } @else if (branches().length > 1) {
      <div class="flex flex-wrap items-center gap-2">
        <label for="branch-menu-picker" class="text-label-lg text-foreground">Thiết lập món bán theo chi nhánh</label>
        <nz-select
          nzId="branch-menu-picker"
          class="w-80 max-w-full"
          name="branch"
          nzShowSearch
          nzPlaceHolder="Tìm chi nhánh theo mã hoặc tên"
          nzNotFoundContent="Không có chi nhánh phù hợp"
          [nzFilterOption]="matchesOption"
          [ngModel]="null"
          (ngModelChange)="open($event)"
        >
          @for (branch of branches(); track branch.id) {
            <nz-option
              [nzValue]="branch.code"
              [nzLabel]="branch.code + ' · ' + branch.name + (branch.active ? '' : ' (ngừng hoạt động)')"
            />
          }
        </nz-select>
      </div>
    }
  `,
})
export class BranchMenuShortcut {
  private readonly router = inject(Router)
  private readonly currentUser = inject(CurrentUser)
  private readonly all = injectBranches()
  protected readonly matchesOption = matchesOption
  protected readonly branches = computed(() => {
    const reach = this.currentUser.branchesWith(P.menuRead)
    return this.all.branches().filter((branch) => reaches(reach, branch.id))
  })
  protected readonly only = computed(() => (this.branches().length === 1 ? this.branches()[0] : undefined))

  protected open(code: string | null): void {
    if (code) void this.router.navigate(['/operations/branches', code, 'menu'])
  }
}
