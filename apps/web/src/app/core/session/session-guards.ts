import { inject } from '@angular/core'
import { type CanMatchFn, Router } from '@angular/router'
import type { PermissionCode } from '../identity/permissions'
import { matchStaffRoute } from '../routing/staff-routes'
import { AuthFlow } from './auth-flow'
import { CurrentUser } from './current-user'

/**
 * The staff application's guard: no staff page (nor its code) loads before
 * GetCurrentUser confirmed the session (other addresses fall through to the
 * 404 page). Without one, the user goes to sign-in
 * and returns here afterwards. When the server cannot be reached, the shell
 * shows the error with a retry. A tab that signed in at the same moment as
 * another can land on that tab's page: it moves on to its own.
 */
export const requireSession: CanMatchFn = async () => {
  const router = inject(Router)
  const currentUser = inject(CurrentUser)
  const auth = inject(AuthFlow)
  const navigation = router.currentNavigation()
  const url = router.serializeUrl(navigation?.finalUrl ?? navigation?.extractedUrl ?? router.parseUrl(router.url))
  // Not a staff page: leave it to the 404 page without asking for a session.
  if (!matchStaffRoute(url.split(/[?#]/, 1)[0] ?? '')) return false
  const outcome = await currentUser.ensure()
  if (outcome === 'signed-out') return router.createUrlTree(['/login'], { queryParams: { redirect: url } })
  if (outcome === 'unavailable') return true
  const target = auth.landedAt(url, currentUser.permissions())
  return target ? router.parseUrl(target) : true
}

/** A staff page whose route data lists permissions matches only for a user who holds all of them. */
export const requirePermission: CanMatchFn = (route) => {
  const permissions: unknown = route.data?.['permissions']
  const currentUser = inject(CurrentUser)
  return !Array.isArray(permissions) || permissions.every((code) => currentUser.can(code as PermissionCode))
}
