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
import {
  LucideChevronDown,
  LucideDynamicIcon,
  LucideLogOut,
  LucideMonitorSmartphone,
  LucidePanelLeft,
  LucideUserRound,
  LucideX,
} from '@lucide/angular'
import type { EffectivePermission } from '@vietstar/api-client/identity'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { filter, map } from 'rxjs'
import { initials } from '../../core/format/format'
import { hasGlobalPermission, type PermissionCode } from '../../core/identity/permissions'
import { AuthFlow } from '../../core/session/auth-flow'
import { CurrentUser } from '../../core/session/current-user'
import { SkipLink } from '../../shared/ui/skip-link'
import { ErrorState, LoadingState } from '../../shared/ui/states'
import { breadcrumbTrail, NAV_SECTIONS, QUICK_ACTIONS, visible } from './navigation'
import { QuickSearch } from './quick-search'

const COLLAPSE_KEY = 'vietstar.sidebar-collapsed'

function leaf(route: ActivatedRouteSnapshot): ActivatedRouteSnapshot {
  let current = route
  while (current.firstChild) current = current.firstChild
  return current
}

/**
 * Authenticated layout. The staff routes' guards confirmed the session and
 * the page's permission before it renders (see core/session/session-guards);
 * when the current user could not be loaded, it shows the error with a retry.
 * Navigation and quick actions follow the user's permissions, and a change of
 * those permissions sends the current address through the guards again.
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
    NzButtonModule,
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

  protected readonly user = this.currentUser.user
  /** Why the current user could not be loaded (the guard lets the shell show it with a retry). */
  protected readonly error = this.currentUser.error
  protected readonly name = computed(() => this.user()?.displayName || this.user()?.username || '')
  protected readonly initials = computed(() => initials(this.name()))

  private readonly can = (code: PermissionCode) => hasGlobalPermission(this.currentUser.permissions(), code)
  protected readonly sections = computed(() => {
    this.currentUser.permissions()
    return NAV_SECTIONS.map((section) => ({ ...section, items: visible(section.items, this.can) })).filter((s) => s.items.length > 0)
  })
  protected readonly destinations = computed(() => this.sections().flatMap((section) => section.items))
  protected readonly actions = computed(() => {
    this.currentUser.permissions()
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
    // Different permissions (an access change, a successful retry after an error): match the address again, so
    // the page's guard decides anew. A reload that returns the same permissions (after creating a role, say) must
    // not, or it would cancel the navigation the page has just started. Without a user (the session ended) the
    // expiry handling leads to sign-in instead.
    let known = untracked(() => permissionKey(this.currentUser.value()?.permissions))
    effect(() => {
      const state = this.currentUser.value()
      const key = permissionKey(state?.permissions)
      if (!state || key === known) return
      known = key
      untracked(() => void this.router.navigateByUrl(this.router.url, { onSameUrlNavigation: 'reload', replaceUrl: true }))
    })
    effect(() => {
      if (this.desktop()) this.closeDrawer()
    })
    inject(DestroyRef).onDestroy(() => {
      this.closeDrawer()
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

  protected retry(): void {
    void this.currentUser.load()
  }

  protected signOut(): void {
    this.auth.signOut()
  }
}

/** The permissions as a comparable value: code and scope, in a stable order. */
function permissionKey(permissions: readonly EffectivePermission[] | undefined): string | undefined {
  return permissions
    ?.map((p) => `${p.code} ${p.scope?.kind ?? ''} ${p.scope?.resourceType ?? ''} ${p.scope?.resourceId ?? ''}`)
    .sort()
    .join('\n')
}
