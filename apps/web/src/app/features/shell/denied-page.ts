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
  private readonly segments = toSignal(inject(ActivatedRoute).url, { requireSync: true })
  protected readonly code = computed(() => matchStaffRoute(`/${this.segments().join('/')}`)?.permission)
}
