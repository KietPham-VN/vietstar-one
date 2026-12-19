import { ChangeDetectionStrategy, Component, computed, effect, inject, input } from '@angular/core'
import { RouterLink } from '@angular/router'
import { P } from '../../core/identity/permissions'
import { CurrentUser } from '../../core/session/current-user'
import { QueryState } from '../../shared/ui/query-state'
import { EmptyState } from '../../shared/ui/states'
import { OpenShift } from './open-shift'
import { OrderScreen } from './order-screen'
import { PosSession } from './pos-session'

/**
 * The counter of one branch (`/pos/:branch`): opening the shift while none is open, then the order screen. In 06.1 only
 * the person who opened the shift sells in it, so anyone else is told so instead of meeting a refusal on every tap.
 */
@Component({
  selector: 'vs-pos-counter-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, QueryState, EmptyState, OpenShift, OrderScreen],
  host: { class: 'flex min-h-0 flex-1 flex-col' },
  template: `
    <vs-query-state class="flex min-h-0 flex-1 flex-col" [query]="session.branchesQuery">
      <ng-template>
        @if (session.branch(); as current) {
          <vs-query-state class="flex min-h-0 flex-1 flex-col" [query]="session.shiftQuery">
            <ng-template>
              @if (!session.shift()) {
                @if (canOpen()) {
                  <vs-open-shift [branch]="current" />
                } @else {
                  <div class="mx-auto max-w-lg p-8">
                    <vs-empty-state title="Chi nhánh chưa mở ca" description="Người có quyền mở ca cần mở ca trước khi bán hàng." />
                  </div>
                }
              } @else if (!session.inShift()) {
                <div class="mx-auto max-w-lg p-8">
                  <vs-empty-state
                    title="Bạn không tham gia ca đang mở"
                    description="Trong giai đoạn này, chỉ người mở ca bán hàng và thu tiền trong ca đó."
                  />
                </div>
              } @else {
                <vs-order-screen [branch]="current" [orderId]="order()" />
              }
            </ng-template>
          </vs-query-state>
        } @else {
          <div class="mx-auto max-w-lg space-y-4 p-8">
            <vs-empty-state
              title="Không bán hàng được tại chi nhánh này"
              description="Chi nhánh không tồn tại, đã ngừng hoạt động hoặc bạn không có quyền bán hàng tại đó."
            />
            <a class="vs-button vs-button-secondary" routerLink="/pos">Chọn chi nhánh khác</a>
          </div>
        }
      </ng-template>
    </vs-query-state>
  `,
})
export class PosCounterPage {
  private readonly currentUser = inject(CurrentUser)
  protected readonly session = inject(PosSession)
  /** The route's branch code. */
  readonly branch = input.required<string>()
  /** The `order` query parameter: the order being taken. */
  readonly order = input<string>()
  protected readonly canOpen = computed(() => {
    const branch = this.session.branch()
    return !!branch && this.currentUser.canAt(P.shiftsOpen, branch.id)
  })

  constructor() {
    effect(() => {
      this.session.branchCode.set(this.branch())
      this.session.permission.set(P.ordersCreate)
    })
  }
}
