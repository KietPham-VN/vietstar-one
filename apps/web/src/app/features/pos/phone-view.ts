import { BreakpointObserver } from '@angular/cdk/layout'
import { Location } from '@angular/common'
import { effect, inject, type Signal, untracked } from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import { ActivatedRoute, Router } from '@angular/router'
import { map } from 'rxjs'

/** Below the tablet widths the POS is laid out for (DESIGN.md "POS screens"). */
export const PHONE = '(max-width: 767.98px)'

export function injectPhone(): Signal<boolean> {
  return toSignal(
    inject(BreakpointObserver)
      .observe(PHONE)
      .pipe(map((state) => state.matches)),
    { initialValue: false },
  )
}

export type PhoneViewName = 'item' | 'order'

/**
 * A phone's full-screen layers (the add sheet, the order), named by the `view` query parameter so that the browser's
 * Back closes the layer and stays on the counter.
 */
export function injectPhoneView(view: Signal<string | undefined>, orderId: Signal<string | undefined>) {
  const router = inject(Router)
  const route = inject(ActivatedRoute)
  const location = inject(Location)
  /** The layer has a history entry of its own to go back from. */
  let pushed = false
  /** The order in the address while a layer was open: the entry below may not name it yet. */
  let kept: string | undefined
  const replace = (queryParams: Record<string, string | null>) =>
    void router.navigate([], { relativeTo: route, queryParams, queryParamsHandling: 'merge', replaceUrl: true })

  effect(() => {
    const open = view()
    const order = orderId()
    untracked(() => {
      if (open) {
        kept = order ?? kept
        return
      }
      pushed = false
      if (kept && !order) replace({ order: kept })
      kept = undefined
    })
  })

  return {
    open(name: PhoneViewName): void {
      pushed = true
      void router.navigate([], { relativeTo: route, queryParams: { view: name }, queryParamsHandling: 'merge' })
    },
    close(): void {
      // The address is asked too: Back closes a dialog before the router has read the new address, and a second step
      // back would leave the counter.
      if (!view() || !location.path().includes('view=')) return
      if (pushed) location.back()
      else replace({ view: null })
    },
    /** Forgets the order of the layer, when a new one is started from it. */
    forget(): void {
      kept = undefined
    },
  }
}
