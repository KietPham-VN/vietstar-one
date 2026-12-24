import { inject, type Signal } from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import { ActivatedRoute, type ParamMap, Router } from '@angular/router'

/** The query parameters of the current page, which hold a list's filters and order. */
export interface UrlState {
  readonly params: Signal<ParamMap>
  /** A parameter's value; empty when the address has none. */
  readonly param: (name: string) => string
  /** Changes some parameters and keeps the others; an empty value removes one. */
  readonly go: (change: Readonly<Record<string, string>>) => void
}

export function injectUrlState(): UrlState {
  const route = inject(ActivatedRoute)
  const router = inject(Router)
  const params = toSignal(route.queryParamMap, { requireSync: true })
  return {
    params,
    param: (name) => params().get(name) ?? '',
    go: (change) => {
      const queryParams = Object.fromEntries(Object.entries(change).map(([name, value]) => [name, value || null]))
      void router.navigate([], { relativeTo: route, queryParams, queryParamsHandling: 'merge' })
    },
  }
}
