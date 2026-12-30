import { ChangeDetectionStrategy, Component, computed, effect, inject, untracked } from '@angular/core'
import { Router, RouterLink } from '@angular/router'
import { WorkingBranch } from '../../core/operations/working-branch'
import { QueryState } from '../../shared/ui/query-state'
import { EmptyState } from '../../shared/ui/states'
import { PosSession } from './pos-session'

/**
 * Choosing the branch and the mode: selling (`/pos/:branch`), preparation (`/pos/:branch/preparation`) or the order
 * history (`/pos/:branch/orders`), each shown at the branches where the user may open it (ADR 0014). With one branch
 * and one mode there is nothing to choose, so it goes straight there. The working branch is listed first.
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
          @if (places().length === 0) {
            <vs-empty-state
              title="Không có chi nhánh để bán hàng, pha chế hoặc xem đơn"
              description="Bạn chưa có quyền bán hàng, pha chế hoặc xem đơn tại chi nhánh nào đang hoạt động. Liên hệ quản trị viên để được phân quyền."
            />
          }
          <ul class="grid gap-pos-gap sm:grid-cols-2">
            @for (place of places(); track place.branch.id) {
              @let branch = place.branch;
              <li class="flex flex-col gap-3 rounded-md border border-border bg-surface p-4">
                <div class="space-y-1">
                  <h2 class="text-headline-sm">{{ branch.name }}</h2>
                  <p class="text-body-sm text-muted">{{ branch.code }} · {{ branch.address }}</p>
                </div>
                <div class="flex flex-wrap gap-pos-gap">
                  @if (place.sell) {
                    <a
                      class="vs-button vs-button-primary flex-1"
                      [routerLink]="['/pos', branch.code]"
                      [attr.aria-label]="'Bán hàng tại ' + branch.name"
                      >Bán hàng</a
                    >
                  }
                  @if (place.prepare) {
                    <a
                      class="vs-button vs-button-secondary flex-1"
                      [routerLink]="['/pos', branch.code, 'preparation']"
                      [attr.aria-label]="'Pha chế tại ' + branch.name"
                      >Pha chế</a
                    >
                  }
                  @if (place.history) {
                    <a
                      class="vs-button vs-button-secondary flex-1"
                      [routerLink]="['/pos', branch.code, 'orders']"
                      [attr.aria-label]="'Lịch sử đơn tại ' + branch.name"
                      >Lịch sử đơn</a
                    >
                  }
                </div>
              </li>
            }
          </ul>
        </ng-template>
      </vs-query-state>
    </div>
  `,
})
export class PosHomePage {
  private readonly router = inject(Router)
  protected readonly session = inject(PosSession)
  private readonly working = inject(WorkingBranch)
  /** The active branches where the user may sell, prepare or read the orders, the working branch first. */
  protected readonly places = computed(() =>
    this.session
      .branches()
      .map((branch) => ({
        branch,
        sell: this.session.mayOpen('sell', branch.id),
        prepare: this.session.mayOpen('prepare', branch.id),
        history: this.session.mayOpen('history', branch.id),
      }))
      .filter((place) => place.sell || place.prepare || place.history)
      .toSorted((a, b) => Number(b.branch.id === this.working.id()) - Number(a.branch.id === this.working.id())),
  )

  constructor() {
    this.session.branchCode.set(undefined)
    effect(() => {
      const places = this.places()
      const only = places[0]
      if (this.session.branchesQuery.isPending() || places.length !== 1 || !only) return
      const modes = [only.sell && [], only.prepare && ['preparation'], only.history && ['orders']].filter((mode) => mode !== false)
      const [mode] = modes
      if (modes.length !== 1 || !mode) return
      untracked(() => void this.router.navigate(['/pos', only.branch.code, ...mode], { replaceUrl: true }))
    })
  }
}
