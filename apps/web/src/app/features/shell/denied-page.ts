import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import { ActivatedRoute } from '@angular/router'
import { permissionLabel } from '../../core/identity/permissions'
import { matchStaffRoute, routePermissions } from '../../core/routing/staff-routes'
import { CurrentUser } from '../../core/session/current-user'
import { PermissionDeniedState } from '../../shared/ui/states'

/**
 * A staff page whose permission the user lacks (its route guard refused it): the 403 state, naming the first one
 * missing in words.
 */
@Component({
  selector: 'vs-denied-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PermissionDeniedState],
  template: `<vs-permission-denied-state [needed]="needed()" />`,
})
export class DeniedPage {
  private readonly route = inject(ActivatedRoute)
  private readonly currentUser = inject(CurrentUser)
  private readonly segments = toSignal(this.route.url, { requireSync: true })
  /** The whole path, from the root: the page also sits inside a group (`/pos/...`), whose prefix its own URL lacks. */
  protected readonly needed = computed(() => {
    this.segments()
    const path = this.route.pathFromRoot.flatMap((route) => route.snapshot.url.map((segment) => segment.path))
    const route = matchStaffRoute(`/${path.join('/')}`)
    if (!route) return undefined
    const needed = routePermissions(route)
    const code = needed.find((permission) => !this.currentUser.can(permission)) ?? needed[0]
    return code && permissionLabel(code)
  })
}
