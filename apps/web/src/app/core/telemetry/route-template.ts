import type { ActivatedRouteSnapshot, Router } from '@angular/router'

/** The page as its route is written, never its address: /admin/users/:userId. */
export function routeTemplate(router: Router): string {
  const words: string[] = []
  let route: ActivatedRouteSnapshot | null = router.routerState.snapshot.root
  for (; route; route = route.firstChild) if (route.routeConfig?.path) words.push(route.routeConfig.path)
  return `/${words.join('/')}`
}
