import { BreakpointObserver } from '@angular/cdk/layout'
import { inject, type Signal } from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import { map } from 'rxjs'

/** Tailwind's `md` and `xl`: from there a list is a table, below it stacked cards, which name the same actions. */
const WIDTHS = { md: 768, xl: 1280 } as const

/** Whether the window is narrower than a breakpoint: for content that is another one there, not only laid out anew. */
export function injectNarrowerThan(breakpoint: keyof typeof WIDTHS): Signal<boolean> {
  return toSignal(
    inject(BreakpointObserver)
      .observe(`(max-width: ${String(WIDTHS[breakpoint] - 0.02)}px)`)
      .pipe(map((state) => state.matches)),
    { initialValue: false },
  )
}
