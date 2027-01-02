import { DOCUMENT } from '@angular/common'
import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject } from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import { type IsActiveMatchOptions, NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router'
import { filter, map } from 'rxjs'
import { LucideLogOut, LucideWifiOff } from '@lucide/angular'
import { branchClock, DEFAULT_TIME_ZONE, shiftStart } from '../../core/operations/shift-time'
import { CurrentUser } from '../../core/session/current-user'
import { rematchOnPermissionChange } from '../../core/session/permission-rematch'
import { PendingLink, RouteReveal } from '../../shared/ui/route-feedback'
import { SkipLink } from '../../shared/ui/skip-link'
import { ErrorState } from '../../shared/ui/states'
import { PosSession } from './pos-session'
import { PosSubmission } from './pos-submission'

/** Keeps `--vs-visual-height` at the height the virtual keyboard leaves, which `svh` does not follow everywhere. */
function followVisualViewport(document: Document, destroyed: DestroyRef): void {
  const viewport = document.defaultView?.visualViewport
  if (!viewport) return
  const style = document.documentElement.style
  const follow = () => {
    // A pinch zoom shrinks the visual viewport too, and wider screens keep their layout: neither is followed.
    if (viewport.scale !== 1) return
    if (viewport.width < 768) style.setProperty('--vs-visual-height', `${viewport.height}px`)
    else style.removeProperty('--vs-visual-height')
  }
  follow()
  viewport.addEventListener('resize', follow)
  destroyed.onDestroy(() => {
    viewport.removeEventListener('resize', follow)
    style.removeProperty('--vs-visual-height')
  })
}

/**
 * The POS frame (DESIGN.md "POS screens", W8 §3): no sidebar, a 48 px bar with the branch, the signed-in employee, the
 * open shift with the day it started, and the way back, in the POS scale. Below 1024 px the branch, employee and shift
 * take a line of their own above the bar. Long names wrap and the bar grows: a hint on them would need a mouse. Below
 * 768 px selling has a phone layout; preparation and the order history say the screen is too small.
 */
@Component({
  selector: 'vs-pos-frame',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet, RouterLink, RouterLinkActive, LucideLogOut, LucideWifiOff, SkipLink, PendingLink, RouteReveal, ErrorState],
  providers: [PosSession, PosSubmission],
  host: { class: 'vs-pos flex h-(--vs-visual-height,100svh) flex-col overflow-hidden bg-background text-foreground' },
  template: `
    <a
      href="#main"
      vsSkipLink
      class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-sm focus:bg-surface focus:px-3 focus:py-2 focus:text-label-lg focus:shadow-overlay"
      >Chuyển đến nội dung chính</a
    >
    <header class="flex shrink-0 flex-wrap items-center gap-x-4 border-b border-border bg-surface px-4 lg:min-h-12 lg:flex-nowrap">
      <div
        class="flex w-full min-w-0 items-center gap-x-4 pt-1.5 text-body-sm lg:w-auto lg:flex-1 lg:flex-col lg:items-start lg:py-0.5"
        data-testid="pos-identity"
      >
        <p class="m-0 flex max-w-full min-w-0 flex-wrap gap-x-2">
          <span class="min-w-0 text-label-sm break-words text-foreground">
            @if (session.branch(); as branch) {
              {{ branch.name }}&nbsp;({{ branch.code }})
            } @else {
              Quầy POS
            }
          </span>
          @if (session.userName(); as name) {
            <span class="min-w-0 break-words text-muted"><span class="sr-only">Nhân viên: </span>{{ name }}</span>
          }
        </p>
        @if (shiftText(); as text) {
          <p class="m-0 max-w-full shrink-0 text-muted tabular-nums" data-testid="pos-shift">{{ text }}</p>
        }
      </div>
      @if (session.branch(); as branch) {
        @if (modes() > 1) {
          <nav class="flex flex-wrap gap-2" aria-label="Chế độ quầy">
            @if (canSell()) {
              <a
                class="vs-button vs-button-ghost vs-button-sm"
                [routerLink]="['/pos', branch.code]"
                vsPendingLink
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
                vsPendingLink
                routerLinkActive="bg-primary-container text-on-primary-container"
                ariaCurrentWhenActive="page"
                >Pha chế</a
              >
            }
            @if (canRead()) {
              <a
                class="vs-button vs-button-ghost vs-button-sm"
                [routerLink]="['/pos', branch.code, 'orders']"
                [queryParams]="session.historyFilters()[branch.code]"
                vsPendingLink
                routerLinkActive="bg-primary-container text-on-primary-container"
                ariaCurrentWhenActive="page"
                >Lịch sử đơn</a
              >
            }
          </nav>
        }
      }
      <span class="flex-1 lg:hidden"></span>
      <span class="text-body-sm text-muted tabular-nums max-md:hidden" aria-label="Giờ hiện tại">{{ clockNow() }}</span>
      <a class="vs-button vs-button-ghost vs-button-sm my-0.5 lg:my-0" routerLink="/dashboard" vsPendingLink
        ><svg lucideLogOut aria-hidden="true"></svg><span class="max-md:sr-only">Thoát POS</span></a
      >
    </header>
    @if (session.unreachable()) {
      <div role="alert" class="flex items-center gap-3 border-b border-error bg-error-container px-4 py-2 text-on-error-container">
        <svg lucideWifiOff class="size-reading-icon shrink-0" aria-hidden="true"></svg>
        <span class="flex-1 text-label-lg">Mất kết nối máy chủ. Thao tác vừa rồi chưa được xác nhận; làm lại sẽ không bị ghi trùng.</span>
        <button type="button" class="vs-button vs-button-secondary vs-button-sm" (click)="retry()">Thử lại</button>
      </div>
    }
    @if (wideOnly()) {
      <p class="m-6 text-body-md text-muted md:hidden">
        Màn hình quá nhỏ cho trang này. Hãy dùng máy tính bảng hoặc máy tính có chiều rộng từ 768 px.
      </p>
    }
    <main
      id="main"
      tabindex="-1"
      class="min-h-0 flex-1 flex-col overflow-y-auto focus:outline-none"
      [class]="wideOnly() ? 'hidden md:flex' : 'flex'"
    >
      @if (currentUser.error(); as error) {
        <div class="mx-auto max-w-lg p-8"><vs-error-state [error]="error" (retry)="reloadUser()" /></div>
      } @else {
        <router-outlet vsRouteReveal />
      }
    </main>
  `,
})
export class PosFrame {
  protected readonly session = inject(PosSession)
  protected readonly currentUser = inject(CurrentUser)
  private readonly router = inject(Router)
  private readonly url = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map((event) => event.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  )
  /** Preparation and the order history are not laid out for a phone; choosing a branch and selling are. */
  protected readonly wideOnly = computed(() => /^\/pos\/[^/?]+\/(preparation|orders)(\?|$)/.test(this.url()))
  /** The modes offered at the branch shown (ADR 0014); before a branch is known, those held anywhere. */
  protected readonly canSell = computed(() => this.session.mayOpen('sell', this.branchId()))
  protected readonly canPrepare = computed(() => this.session.mayOpen('prepare', this.branchId()))
  protected readonly canRead = computed(() => this.session.mayOpen('history', this.branchId()))
  private readonly branchId = computed(() => this.session.branches().find((candidate) => candidate.code === this.session.branchCode())?.id)
  /** How many of the three modes the user may open; the switch shows only when there is something to switch to. */
  protected readonly modes = computed(() => [this.canSell(), this.canPrepare(), this.canRead()].filter(Boolean).length)
  private readonly timeZone = computed(() => this.session.branch()?.timeZone || DEFAULT_TIME_ZONE)
  protected readonly clockNow = computed(() => branchClock(new Date(this.session.now()), this.timeZone()))
  /** The open shift's start or that there is none; nothing while the branch's shift is loading or could not be read. */
  protected readonly shiftText = computed(() => {
    const answer = this.session.shiftQuery.data()
    if (!answer) return undefined
    if (!answer.shift) return 'Chưa mở ca'
    const { openedAt } = answer.shift
    return openedAt ? `Ca mở ${shiftStart(openedAt, this.timeZone(), new Date(this.session.now()))}` : 'Ca đang mở'
  })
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
    followVisualViewport(inject(DOCUMENT), inject(DestroyRef))
  }

  protected retry(): void {
    this.session.recheck()
  }

  protected reloadUser(): void {
    void this.currentUser.load()
  }
}
