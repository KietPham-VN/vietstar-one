import { DestroyRef, DOCUMENT, inject, Injectable, signal } from '@angular/core'

export type AnalyticsChoice = 'granted' | 'denied'

const KEY = 'vietstar-analytics'

/** The visitor's answer, kept in this browser only. Undefined until they give one: nothing is measured meanwhile. */
@Injectable({ providedIn: 'root' })
export class AnalyticsConsent {
  private readonly state = signal(stored())
  readonly choice = this.state.asReadonly()

  constructor() {
    // An answer given in another tab counts in this one at once. The renderer has no window.
    const window = inject(DOCUMENT).defaultView
    const changed = ({ key }: StorageEvent) => {
      if (key === KEY || key === null) this.state.set(stored())
    }
    window?.addEventListener('storage', changed)
    inject(DestroyRef).onDestroy(() => window?.removeEventListener('storage', changed))
  }

  choose(choice: AnalyticsChoice): void {
    try {
      localStorage.setItem(KEY, choice)
    } catch {
      // Storage is blocked or full: the answer holds for this page view, and the next one asks again.
    }
    this.state.set(choice)
  }
}

function stored(): AnalyticsChoice | undefined {
  try {
    const value = localStorage.getItem(KEY)
    return value === 'granted' || value === 'denied' ? value : undefined
  } catch {
    // Blocked storage, or the renderer, which has none.
    return undefined
  }
}
