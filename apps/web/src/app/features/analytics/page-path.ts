import { PRIMARY_OUTLET, type Router } from '@angular/router'

/** The open page's path without matrix parameters, which the router ignores and somebody may have typed. */
export function pagePath(router: Router): string {
  const page = router.parseUrl(router.url).root.children[PRIMARY_OUTLET]
  return `/${page?.segments.map(({ path }) => encodeURIComponent(path)).join('/') ?? ''}`
}
