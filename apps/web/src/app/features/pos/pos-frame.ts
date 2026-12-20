import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core'
import { type IsActiveMatchOptions, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router'
import { LucideLogOut, LucideWifiOff } from '@lucide/angular'
import { P, type PermissionCode } from '../../core/identity/permissions'
import { CurrentUser } from '../../core/session/current-user'
import { rematchOnPermissionChange } from '../../core/session/permission-rematch'
import { SkipLink } from '../../shared/ui/skip-link'
import { ErrorState } from '../../shared/ui/states'
import { PosSession } from './pos-session'

const time = new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' })

/**
 * The POS frame (DESIGN.md "POS screens", W8 §3): no sidebar, a 48 px bar with the branch, the open shift, the
 * signed-in employee and the way back, in the POS scale. Below 768 px it says the screen is too small.
 */
@Component({
  selector: 'vs-pos-frame',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet, RouterLink, RouterLinkActive, LucideLogOut, LucideWifiOff, SkipLink, ErrorState],
  providers: [PosSession],
  host: { class: 'vs-pos flex h-svh flex-col overflow-hidden bg-background text-foreground' },
  template: `
    <a
      href="#main"
      vsSkipLink
      class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-sm focus:bg-surface focus:px-3 focus:py-2 focus:text-label-lg focus:shadow-overlay"
      >Chuyển đến nội dung chính</a
    >
    <header class="flex h-12 shrink-0 items-center gap-4 border-b border-border bg-surface px-4">
      <span class="text-label-sm text-foreground">{{ branchTitle() }}</span>
      @if (session.shift(); as shift) {
        <span class="hidden truncate text-body-sm text-muted lg:inline">Ca mở {{ clock(shift.openedAt) }} · {{ session.userName() }}</span>
      }
      @if (session.branch(); as branch) {
        @if (modes() > 1) {
          <nav class="flex gap-2" aria-label="Chế độ quầy">
            @if (canSell()) {
              <a
                class="vs-button vs-button-ghost vs-button-sm"
                [routerLink]="['/pos', branch.code]"
                routerLinkActive="bg-primary-container text-on-primary-container"
                [routerLinkActiveOptions]="sellingActive"
                ariaCurrentWhenActive="page"
                >Bán hàng</a
              >
            }
            @if (canPrepare()) {
              <a
                class="vs-button vs-button-ghost vs-button-sm"
                [routerLink]="['/pos', branch.code, 'preparation']"
                routerLinkActive="bg-primary-container text-on-primary-container"
                ariaCurrentWhenActive="page"
                >Pha chế</a
              >
            }
            @if (canRead()) {
              <a
                class="vs-button vs-button-ghost vs-button-sm"
                [routerLink]="['/pos', branch.code, 'orders']"
                routerLinkActive="bg-primary-container text-on-primary-container"
                ariaCurrentWhenActive="page"
                >Lịch sử đơn</a
              >
            }
          </nav>
        }
      }
      <span class="flex-1"></span>
      <span class="text-body-sm text-muted tabular-nums" aria-label="Giờ hiện tại">{{ clockNow() }}</span>
      <a class="vs-button vs-button-ghost vs-button-sm" routerLink="/dashboard"><svg lucideLogOut aria-hidden="true"></svg>Thoát POS</a>
    </header>
    @if (session.unreachable()) {
      <div role="alert" class="flex items-center gap-3 border-b border-error bg-error-container px-4 py-2 text-on-error-container">
        <svg lucideWifiOff class="size-reading-icon shrink-0" aria-hidden="true"></svg>
        <span class="flex-1 text-label-lg">Mất kết nối máy chủ. Thao tác vừa rồi chưa được xác nhận; làm lại sẽ không bị ghi trùng.</span>
        <button type="button" class="vs-button vs-button-secondary vs-button-sm" (click)="retry()">Thử lại</button>
      </div>
    }
    <p class="m-6 text-body-md text-muted md:hidden">
      Màn hình quá nhỏ cho quầy POS. Hãy dùng máy tính bảng hoặc máy tính có chiều rộng từ 768 px.
    </p>
    <main id="main" tabindex="-1" class="hidden min-h-0 flex-1 flex-col overflow-y-auto md:flex">
      @if (currentUser.error(); as error) {
        <div class="mx-auto max-w-lg p-8"><vs-error-state [error]="error" (retry)="reloadUser()" /></div>
      } @else {
        <router-outlet />
      }
    </main>
  `,
})
export class PosFrame {
  protected readonly session = inject(PosSession)
  protected readonly currentUser = inject(CurrentUser)
  /** The modes offered at the branch shown (ADR 0014); before a branch is known, those held anywhere. */
  protected readonly canSell = computed(() => this.holds(P.ordersCreate))
  protected readonly canPrepare = computed(() => this.holds(P.ordersPrepare))
  protected readonly canRead = computed(() => this.holds(P.ordersRead))
  /** How many of the three modes the user may open; the switch shows only when there is something to switch to. */
  protected readonly modes = computed(() => [this.canSell(), this.canPrepare(), this.canRead()].filter(Boolean).length)
  protected readonly branchTitle = computed(() => {
    const branch = this.session.branch()
    return branch ? `${branch.name} (${branch.code})` : 'Quầy POS'
  })
  protected readonly clockNow = computed(() => time.format(this.session.now()))
  /** "Bán hàng" stays active while an order is open (`?order=`), but not on the preparation list below it. */
  protected readonly sellingActive: IsActiveMatchOptions = {
    paths: 'exact',
    queryParams: 'ignored',
    matrixParams: 'ignored',
    fragment: 'ignored',
  }

  constructor() {
    // A successful retry of the user (or an access change) runs the page's guard again: a page refused while the user
    // could not be loaded opens once they can.
    rematchOnPermissionChange()
  }

  protected clock(at: { seconds: bigint } | undefined): string {
    return at ? time.format(Number(at.seconds) * 1000) : ''
  }

  protected retry(): void {
    this.session.recheck()
  }

  private holds(code: PermissionCode): boolean {
    const branch = this.session.branches().find((candidate) => candidate.code === this.session.branchCode())
    return branch ? this.currentUser.canAt(code, branch.id) : this.currentUser.can(code)
  }

  protected reloadUser(): void {
    void this.currentUser.load()
  }
}
