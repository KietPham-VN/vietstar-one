import { ChangeDetectionStrategy, Component, computed, effect, inject, untracked } from '@angular/core'
import { Router, RouterLink } from '@angular/router'
import { P } from '../../core/identity/permissions'
import { CurrentUser } from '../../core/session/current-user'
import { QueryState } from '../../shared/ui/query-state'
import { EmptyState } from '../../shared/ui/states'
import { PosSession } from './pos-session'

/**
 * Choosing the branch and the mode: selling (`/pos/:branch`) or preparation (`/pos/:branch/preparation`), each shown
 * with its permission. With one active branch and one mode there is nothing to choose, so it goes straight there.
 */
@Component({
  selector: 'vs-pos-home-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, QueryState, EmptyState],
  template: `
    <div class="mx-auto w-full max-w-4xl p-6">
      <h1 class="mb-4 text-headline-lg">Chọn chi nhánh</h1>
      <vs-query-state [query]="session.branchesQuery">
        <ng-template>
          @if (session.branches().length === 0) {
            <vs-empty-state title="Chưa có chi nhánh nào đang hoạt động" description="Người quản lý cần thêm chi nhánh trước." />
          }
          <ul class="grid gap-pos-gap sm:grid-cols-2">
            @for (branch of session.branches(); track branch.id) {
              <li class="flex flex-col gap-3 rounded-md border border-border bg-surface p-4">
                <div>
                  <h2 class="text-headline-sm">{{ branch.name }}</h2>
                  <p class="text-body-sm text-muted">{{ branch.code }} · {{ branch.address }}</p>
                </div>
                <div class="flex flex-wrap gap-pos-gap">
                  @if (canSell()) {
                    <a
                      class="vs-button vs-button-primary flex-1"
                      [routerLink]="['/pos', branch.code]"
                      [attr.aria-label]="'Bán hàng tại ' + branch.name"
                      >Bán hàng</a
                    >
                  }
                  @if (canPrepare()) {
                    <a
                      class="vs-button vs-button-secondary flex-1"
                      [routerLink]="['/pos', branch.code, 'preparation']"
                      [attr.aria-label]="'Pha chế tại ' + branch.name"
                      >Pha chế</a
                    >
                  }
                </div>
              </li>
            }
          </ul>
          @if (!canSell() && !canPrepare()) {
            <p class="mt-4 text-body-md text-muted">Tài khoản của bạn chưa có quyền bán hàng hoặc pha chế.</p>
          }
        </ng-template>
      </vs-query-state>
    </div>
  `,
})
export class PosHomePage {
  private readonly router = inject(Router)
  private readonly currentUser = inject(CurrentUser)
  protected readonly session = inject(PosSession)
  protected readonly canSell = computed(() => this.currentUser.can(P.ordersCreate))
  protected readonly canPrepare = computed(() => this.currentUser.can(P.ordersPrepare))

  constructor() {
    this.session.branchCode.set(undefined)
    effect(() => {
      const branches = this.session.branches()
      if (this.session.branchesQuery.isPending() || branches.length !== 1 || this.canSell() === this.canPrepare()) return
      const code = branches[0]?.code ?? ''
      untracked(() => void this.router.navigate(this.canSell() ? ['/pos', code] : ['/pos', code, 'preparation'], { replaceUrl: true }))
    })
  }
}
