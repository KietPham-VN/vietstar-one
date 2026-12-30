import { computed, inject, Injectable, type Signal, signal } from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { NavigationEnd, Router, type UrlTree } from '@angular/router'

/**
 * The address every staff list was last shown at in this tab, with its search, filters and order. Only addresses the
 * router itself opened are kept, so a way back never leaves the application, and only in memory: a page opened from a
 * bookmark or loaded again leads back to the plain list. The shell creates it, before the first list is shown.
 */
@Injectable({ providedIn: 'root' })
export class ListAddresses {
  private readonly shown = signal<ReadonlyMap<string, string>>(new Map())

  constructor() {
    inject(Router)
      .events.pipe(takeUntilDestroyed())
      .subscribe((event) => {
        if (!(event instanceof NavigationEnd)) return
        const address = event.urlAfterRedirects.split('#', 1)[0] ?? ''
        const path = address.split('?', 1)[0] ?? ''
        if (this.last(path) !== address) this.shown.update((shown) => new Map(shown).set(path, address))
      })
  }

  /** The list at `path` as it was last shown, or `path` itself. */
  last(path: string): string {
    return this.shown().get(path) ?? path
  }
}

/** Where a link back to the list at `path()` leads: the list as it was left. */
export function injectListAddress(path: () => string): Signal<UrlTree> {
  const lists = inject(ListAddresses)
  const router = inject(Router)
  return computed(() => router.parseUrl(lists.last(path())))
}
