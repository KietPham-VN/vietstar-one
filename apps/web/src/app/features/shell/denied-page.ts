import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import { ActivatedRoute } from '@angular/router'
import { matchStaffRoute } from '../../core/routing/staff-routes'
import { PermissionDeniedState } from '../../shared/ui/states'

/** A staff page whose permission the user lacks (its route guard refused it): the 403 state, naming the permission. */
@Component({
  selector: 'vs-denied-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PermissionDeniedState],
  template: `<vs-permission-denied-state [code]="code()" />`,
})
export class DeniedPage {
  private readonly route = inject(ActivatedRoute)
  private readonly segments = toSignal(this.route.url, { requireSync: true })
  /** The whole path, from the root: the page also sits inside a group (`/pos/...`), whose prefix its own URL lacks. */
  protected readonly code = computed(() => {
    this.segments()
    const path = this.route.pathFromRoot.flatMap((route) => route.snapshot.url.map((segment) => segment.path))
    return matchStaffRoute(`/${path.join('/')}`)?.permission
  })
}
