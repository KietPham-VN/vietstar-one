import type { EffectivePermission } from '@vietstar/api-client/identity'
import { hasGlobalPermission } from '../lib/permissions'
import { safeRedirectTarget, STAFF_HOME } from '../lib/public-paths'
import type { AppRouter } from '../router'

/**
 * Where to go after signing in: the preserved `redirect` (pathname, query and
 * fragment) when it is a safe same-origin staff page that exists and that the
 * signed-in user may open; the staff home page otherwise. The redirect may
 * have been saved for another user, or for permissions since withdrawn.
 */
export function postLoginTarget(
  router: Pick<AppRouter, 'getMatchedRoutes'>,
  redirect: string | undefined,
  permissions: readonly EffectivePermission[],
): string {
  const target = safeRedirectTarget(redirect)
  if (target === STAFF_HOME) return target
  const pathname = target.split(/[?#]/, 1)[0]!
  const [matchedRoutes, rawParams, foundRoute] = router.getMatchedRoutes(pathname)
  // A fuzzy match (`**`) is a parent of a page that does not exist.
  if (!foundRoute || rawParams['**']) return STAFF_HOME
  const allowed = matchedRoutes.every((route) => {
    const permission = route.options.staticData?.permission
    return !permission || hasGlobalPermission(permissions, permission)
  })
  return allowed ? target : STAFF_HOME
}
