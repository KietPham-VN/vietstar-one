import { computed, inject, Injectable } from '@angular/core'
import { type Navigation, Router, type UrlTree } from '@angular/router'

/** The path of an address, without its query and fragment. */
export function pathOf(url: UrlTree): string {
  return url.toString().split(/[?#]/, 1)[0] ?? '/'
}

/** Whether a finished navigation went from one page to another: not the first page, a filter or a jump on the page. */
export function changedPage(navigation: Navigation | null): boolean {
  const from = navigation?.previousNavigation?.finalUrl
  const to = navigation?.finalUrl
  return from !== undefined && to !== undefined && pathOf(from) !== pathOf(to)
}

/**
 * The page being opened, for every frame's feedback (DESIGN.md "Moving between pages"). It is computed from the
 * router's own signals and holds no state, so it ends with the navigation however that ends: opened, redirected,
 * refused, replaced by another, undone with Back, or failed because its code did not load. Data the page then asks for
 * is not part of it.
 */
@Injectable({ providedIn: 'root' })
export class RouteProgress {
  private readonly router = inject(Router)

  /** The path being opened; undefined at rest, for the first page and when only the query or fragment changes. */
  readonly pendingPath = computed(() => {
    const navigation = this.router.currentNavigation()
    const shown = this.router.lastSuccessfulNavigation()?.finalUrl
    if (!navigation || !shown) return undefined
    const target = pathOf(navigation.finalUrl ?? navigation.extractedUrl)
    return target === pathOf(shown) ? undefined : target
  })
}
