import { inject } from '@angular/core'
import { type CanMatchFn, Router, type UrlSegment } from '@angular/router'
import type { PermissionCode } from '../identity/permissions'
import { matchStaffRoute, STAFF_ROUTES } from '../routing/staff-routes'
import { AuthFlow } from './auth-flow'
import { CurrentUser } from './current-user'

const pathOf = (segments: readonly UrlSegment[]) => `/${segments.join('/')}`

/** The address being opened, with its query and fragment, unless a redirect of the route table replaced it. */
function openedAddress(router: Router, segments: readonly UrlSegment[]): string {
  const path = pathOf(segments)
  const navigation = router.currentNavigation()
  const url = router.serializeUrl(navigation?.finalUrl ?? navigation?.extractedUrl ?? router.parseUrl(router.url))
  return url.split(/[?#]/, 1)[0] === path ? url : path
}

/**
 * The staff application's guard: no staff page (nor its code) loads before
 * GetCurrentUser confirmed the session (other addresses fall through to the
 * 404 page). Without one, the user goes to sign-in
 * and returns here afterwards. When the server cannot be reached, the shell
 * shows the error with a retry. A tab that signed in at the same moment as
 * another can land on that tab's page: it moves on to its own.
 */
export const requireSession = (async (_route, segments) => {
  const router = inject(Router)
  const currentUser = inject(CurrentUser)
  const auth = inject(AuthFlow)
  const url = openedAddress(router, segments)
  // Not a staff page: leave it to the 404 page without asking for a session.
  if (!matchStaffRoute(pathOf(segments))) return false
  const outcome = await currentUser.ensure()
  if (outcome === 'signed-out') return router.createUrlTree(['/login'], { queryParams: { redirect: url } })
  if (outcome === 'unavailable') return true
  const target = auth.landedAt(url, currentUser.permissions())
  return target ? router.parseUrl(target) : true
}) satisfies CanMatchFn

/** The first word of every staff address: `admin`, `operations`, `dashboard`… */
const STAFF_AREA = new Set(STAFF_ROUTES.map((route) => route.path.split('/', 1)[0]))

/**
 * The shell's guard: `requireSession` for a staff page. A wrong address opens in the shell too, with its menu, for
 * somebody signed in: whoever this tab knows, or, under a staff address (`/admin/…`), whoever the server knows. Anybody
 * else gets the website's 404 page, and a wrong address of the website asks for no session.
 */
export const requireSessionInStaffArea: CanMatchFn = async (route, segments) => {
  const path = pathOf(segments)
  if (matchStaffRoute(path)) return requireSession(route, segments)
  const currentUser = inject(CurrentUser)
  if (!currentUser.user() && !STAFF_AREA.has(path.split('/')[1] ?? '')) return false
  return (await currentUser.ensure()) === 'signed-in'
}

/** An address that is no staff page, as opposed to one this user may not open. */
export const unknownAddress: CanMatchFn = (_route, segments) => !matchStaffRoute(pathOf(segments))

/** A staff page whose route data lists permissions matches only for a user who holds all of them. */
export const requirePermission: CanMatchFn = (route) => {
  const permissions: unknown = route.data?.['permissions']
  const currentUser = inject(CurrentUser)
  return !Array.isArray(permissions) || permissions.every((code) => currentUser.can(code as PermissionCode))
}
