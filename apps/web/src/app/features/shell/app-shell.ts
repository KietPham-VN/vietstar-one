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
import { LucideArrowLeft, LucideChevronDown, LucideDynamicIcon, LucideLogOut, LucidePanelLeft, LucideX } from '@lucide/angular'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { filter, map } from 'rxjs'
import { initials } from '../../core/format/format'
import { holdsSomewhere, type PermissionCode } from '../../core/identity/permissions'
import { ListAddresses } from '../../core/routing/list-address'
import { RecordName } from '../../core/routing/record-name'
import { canOpenStaffPath } from '../../core/routing/staff-routes'
import { AuthFlow } from '../../core/session/auth-flow'
import { CurrentUser } from '../../core/session/current-user'
import { rematchOnPermissionChange } from '../../core/session/permission-rematch'
import { Hint } from '../../shared/ui/hint'
import { LeaveQuestion } from '../../shared/ui/leave-question'
import { SkipLink } from '../../shared/ui/skip-link'
import { PendingLink, RouteReveal } from '../../shared/ui/route-feedback'
import { ErrorState, LoadingState } from '../../shared/ui/states'
import { MenuScroll } from './menu-scroll'
import { ACCOUNT_LINKS, breadcrumbTrail, NAV_SECTIONS, QUICK_ACTIONS, visible } from './navigation'
import { OpenSections, sectionOf } from './open-sections'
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
    LucideArrowLeft,
    LucideChevronDown,
    LucideLogOut,
    LucideX,
    Hint,
    LeaveQuestion,
    SkipLink,
    PendingLink,
    RouteReveal,
    ErrorState,
    LoadingState,
    MenuScroll,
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
  /** Created with the shell, so every list is remembered as it was left, whatever page leads back to it. */
  private readonly lists = inject(ListAddresses)
  private readonly record = inject(RecordName).shown
  private readonly drawerTemplate = viewChild.required<TemplateRef<unknown>>('drawer')
  private drawer: DialogRef | undefined

  protected readonly user = this.currentUser.user
  /** Why the current user could not be loaded (the guard lets the shell show it with a retry). */
  protected readonly error = this.currentUser.error
  protected readonly name = computed(() => this.user()?.displayName || this.user()?.username || '')
  protected readonly initials = computed(() => initials(this.name()))

  private readonly can = (code: PermissionCode) => holdsSomewhere(this.currentUser.permissions(), code)
  protected readonly sections = computed(() => {
    this.currentUser.permissions()
    return NAV_SECTIONS.map((section) => ({ ...section, items: visible(section.items, this.can) })).filter((s) => s.items.length > 0)
  })
  protected readonly destinations = computed(() => [...this.sections().flatMap((section) => section.items), ...ACCOUNT_LINKS])
  protected readonly accountLinks = ACCOUNT_LINKS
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
  /**
   * The trail with where each level leads: a list as it was left. A level the user may not open is left out. A phone has room for the level above the page only,
   * a tablet for every level but the first.
   */
  protected readonly crumbs = computed(() => {
    const trail = breadcrumbTrail(this.pathname(), this.record()).filter(({ to }) => !to || canOpenStaffPath(to, this.can))
    const page = trail.length - 1
    return trail.map(({ label, to }, index) => {
      const link = to && index < page ? this.router.parseUrl(this.lists.last(to)) : undefined
      if (index === page) return { label, link, fit: page > 0 ? 'shrink-999 max-md:hidden' : '' }
      if (index === page - 1) return { label, link, fit: '' }
      return { label, link, fit: index === 0 ? 'max-lg:hidden' : 'max-md:hidden' }
    })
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
  protected readonly opened = new OpenSections()
  /** The section of the open page: its title is marked while it is folded. */
  protected readonly currentSection = computed(() => sectionOf(this.pathname()))
  protected readonly railCollapsed = computed(() => this.desktop() && this.collapsed())
  protected readonly toggleLabel = computed(() => {
    if (!this.desktop()) return 'Mở menu điều hướng'
    return this.collapsed() ? 'Mở rộng thanh điều hướng' : 'Thu gọn thanh điều hướng'
  })

  constructor() {
    rematchOnPermissionChange()
    effect(() => {
      const pathname = this.pathname()
      untracked(() => {
        this.opened.reveal(pathname)
      })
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
