import { Dialog, type DialogRef } from '@angular/cdk/dialog'
import { NgTemplateOutlet } from '@angular/common'
import { CdkMenu, CdkMenuItem, CdkMenuTrigger } from '@angular/cdk/menu'
import { BreakpointObserver } from '@angular/cdk/layout'
import { createGlobalPositionStrategy } from '@angular/cdk/overlay'
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  Injector,
  signal,
  type TemplateRef,
  untracked,
  viewChild,
} from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import { type ActivatedRouteSnapshot, NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router'
import { Code } from '@connectrpc/connect'
import {
  LucideChevronDown,
  LucideDynamicIcon,
  LucideLogOut,
  LucideMonitorSmartphone,
  LucidePanelLeft,
  LucideUserRound,
  LucideX,
} from '@lucide/angular'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { filter, map } from 'rxjs'
import { hasCode } from '../../core/errors'
import { initials } from '../../core/format/format'
import { hasGlobalPermission, type PermissionCode } from '../../core/identity/permissions'
import { injectQuery } from '../../core/query/query'
import { AuthFlow } from '../../core/session/auth-flow'
import { CurrentUser } from '../../core/session/current-user'
import { watchSessionExpiry } from '../../core/session/session-expiry-watch'
import { sessionDeadlines } from '../../core/session/session-lifetime'
import { SkipLink } from '../../shared/ui/skip-link'
import { ErrorState, LoadingState, PermissionDeniedState } from '../../shared/ui/states'
import { breadcrumbTrail, NAV_SECTIONS, QUICK_ACTIONS, visible } from './navigation'
import { QuickSearch } from './quick-search'

const COLLAPSE_KEY = 'vietstar.sidebar-collapsed'

function leaf(route: ActivatedRouteSnapshot): ActivatedRouteSnapshot {
  let current = route
  while (current.firstChild) current = current.firstChild
  return current
}

/**
 * Authenticated layout. It loads the current user (which also yields the
 * CSRF token after a reload) and renders the staff pages only once that
 * succeeds, so no other call is made without a known session. It watches the
 * session's lifetime, so an expired session leads to the sign-in page even
 * when the user does nothing, and shows the permission-denied state for a
 * route whose permission (route data `permission`) the user lacks.
 *
 * Solid graphite sidebar (240 px, collapsible to 64 px), a 48 px top bar;
 * below 1024 px the sidebar becomes a drawer.
 */
@Component({
  selector: 'vs-app-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    CdkMenu,
    CdkMenuItem,
    CdkMenuTrigger,
    LucideDynamicIcon,
    LucidePanelLeft,
    LucideChevronDown,
    LucideUserRound,
    LucideMonitorSmartphone,
    LucideLogOut,
    LucideX,
    SkipLink,
    ErrorState,
    LoadingState,
    PermissionDeniedState,
    QuickSearch,
  ],
  templateUrl: './app-shell.html',
})
export class AppShell {
  private readonly router = inject(Router)
  private readonly dialog = inject(Dialog)
  private readonly injector = inject(Injector)
  private readonly currentUser = inject(CurrentUser)
  private readonly auth = inject(AuthFlow)
  private readonly drawerTemplate = viewChild.required<TemplateRef<unknown>>('drawer')
  private drawer: DialogRef | undefined

  protected readonly me = injectQuery(() => ({ method: AuthService.method.getCurrentUser, input: {} }))
  /** When the current user last arrived. */
  private readonly receivedAt = computed(() => {
    this.me.data()
    return Date.now()
  })
  /** Unauthenticated is handled globally (redirect to /login); keep a neutral state meanwhile. */
  protected readonly loading = computed(() => this.me.isPending() || (this.me.isError() && hasCode(this.me.error(), Code.Unauthenticated)))
  protected readonly user = computed(() => this.me.data()?.user)
  protected readonly name = computed(() => this.user()?.displayName || this.user()?.username || '')
  protected readonly initials = computed(() => initials(this.name()))

  private readonly can = (code: PermissionCode) => hasGlobalPermission(this.me.data()?.permissions ?? [], code)
  protected readonly sections = computed(() => {
    this.me.data()
    return NAV_SECTIONS.map((section) => ({ ...section, items: visible(section.items, this.can) })).filter((s) => s.items.length > 0)
  })
  protected readonly destinations = computed(() => this.sections().flatMap((section) => section.items))
  protected readonly actions = computed(() => {
    this.me.data()
    return visible(QUICK_ACTIONS, this.can)
  })

  private readonly navigation = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map(() => leaf(this.router.routerState.snapshot.root)),
    ),
    { initialValue: leaf(this.router.routerState.snapshot.root) },
  )
  private readonly pathname = computed(() => {
    this.navigation()
    return this.router.url.split(/[?#]/, 1)[0] ?? '/'
  })
  protected readonly crumbs = computed(() => breadcrumbTrail(this.pathname()))
  /** The permission the current route needs and the user lacks, if any. */
  protected readonly deniedPermission = computed(() => {
    this.me.data()
    const permission: unknown = this.navigation().data['permission']
    return typeof permission === 'string' && !this.can(permission as PermissionCode) ? permission : undefined
  })

  protected readonly desktop = toSignal(
    inject(BreakpointObserver)
      .observe('(min-width: 1024px)')
      .pipe(map((state) => state.matches)),
    {
      initialValue: true,
    },
  )
  protected readonly collapsed = signal(typeof localStorage !== 'undefined' && localStorage.getItem(COLLAPSE_KEY) === '1')
  protected readonly railCollapsed = computed(() => this.desktop() && this.collapsed())
  protected readonly toggleLabel = computed(() =>
    this.desktop() ? (this.collapsed() ? 'Mở rộng thanh điều hướng' : 'Thu gọn thanh điều hướng') : 'Mở menu điều hướng',
  )

  constructor() {
    effect(() => {
      const data = this.me.data()
      this.currentUser.set(data?.user ? { user: data.user, permissions: data.permissions } : null)
    })
    // A tab that signed in at the same moment as another can land on that tab's page: return to its own.
    effect(() => {
      const data = this.me.data()
      if (!data?.user) return
      untracked(() => {
        const target = this.auth.landedAt(this.router.url, data.permissions)
        if (target) void this.router.navigateByUrl(target, { replaceUrl: true })
      })
    })
    // Watch the session's lifetime; a check is GetCurrentUser, whose Unauthenticated sends the user to sign-in.
    effect((onCleanup) => {
      const data = this.me.data()
      const receivedAt = this.receivedAt()
      const deadlines = sessionDeadlines(data?.session, receivedAt)
      if (!deadlines) return
      onCleanup(
        watchSessionExpiry(deadlines, receivedAt, () => {
          this.me.refetch()
        }),
      )
    })
    effect(() => {
      if (this.desktop()) this.closeDrawer()
    })
    inject(DestroyRef).onDestroy(() => {
      this.closeDrawer()
      this.currentUser.set(null)
    })
  }

  protected toggleSidebar(): void {
    if (!this.desktop()) {
      this.openDrawer()
      return
    }
    const next = !this.collapsed()
    this.collapsed.set(next)
    localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0')
  }

  protected openDrawer(): void {
    if (this.drawer) return
    this.drawer = this.dialog.open(this.drawerTemplate(), {
      role: 'dialog',
      ariaLabel: 'Điều hướng chính',
      ariaModal: true,
      autoFocus: 'first-tabbable',
      restoreFocus: true,
      backdropClass: 'vs-dialog-backdrop',
      positionStrategy: createGlobalPositionStrategy(this.injector).left('0').top('0'),
      closeOnNavigation: true,
    })
    this.drawer.closed.subscribe(() => (this.drawer = undefined))
  }

  protected closeDrawer(): void {
    this.drawer?.close()
  }

  protected signOut(): void {
    this.auth.signOut()
  }
}
