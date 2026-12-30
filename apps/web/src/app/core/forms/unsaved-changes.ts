import { computed, DestroyRef, DOCUMENT, effect, inject, Injectable, signal, untracked } from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { type CanDeactivateFn, type Event, NavigationCancel, NavigationError, NavigationStart, Router, Scroll } from '@angular/router'
import { delay, filter, Observable, of, take, takeWhile } from 'rxjs'
import { CurrentUser } from '../session/current-user'
import { fingerprintOf } from './idempotency'

/** How long after a failed navigation the browser asks again. */
const REARM_MS = 1000

/**
 * The staff forms on screen, and the question before leaving them loses something. The router's guard (`confirmLeaving`)
 * asks it in the application's dialog (`vs-leave-question`), the browser asks its own when the tab is closed or
 * reloaded. A form takes part with `askBeforeLeaving` or `askBeforeLeavingEntry`.
 */
@Injectable({ providedIn: 'root' })
export class UnsavedChanges {
  private readonly currentUser = inject(CurrentUser)
  private readonly router = inject(Router)
  private readonly view = inject(DOCUMENT).defaultView
  private readonly forms = signal<readonly (() => boolean)[]>([])
  /** The user gave the changes up: the browser must not ask a second time, should the next page need a full load. */
  private readonly givenUp = signal(false)
  /** Without a session (expired, or ended by the user) nothing can be saved, so nothing holds up the way to sign-in. */
  private readonly any = computed(() => !this.givenUp() && this.currentUser.value() !== null && this.forms().some((changed) => changed()))

  /** Takes the answer to the question being asked: whether to leave. `null` while nothing is asked. */
  readonly answer = signal<((leave: boolean) => void) | null>(null)

  constructor() {
    // The next page could not be opened, so the form is still there. Later, because a reload for a missing script
    // (`reloadOnStaleChunk`) follows the error, and it must not be held up.
    this.router.events
      .pipe(
        filter((event) => event instanceof NavigationError || event instanceof NavigationCancel),
        delay(REARM_MS),
        takeUntilDestroyed(),
      )
      .subscribe(() => {
        this.givenUp.set(false)
      })
    // Only while there is something to lose: a page that listens for no reason is not kept for the Back button.
    effect((onCleanup) => {
      const { view } = this
      if (!view || !this.any()) return
      const ask = (event: BeforeUnloadEvent) => {
        // Signing out ends the session and leaves in the same task, before this effect runs again.
        if (untracked(this.any)) event.preventDefault()
      }
      view.addEventListener('beforeunload', ask)
      onCleanup(() => {
        view.removeEventListener('beforeunload', ask)
      })
    })
  }

  add(changed: () => boolean): () => void {
    this.forms.update((forms) => [...forms, changed])
    this.givenUp.set(false)
    return () => {
      this.forms.update((forms) => forms.filter((other) => other !== changed))
    }
  }

  /** Whether the page may be left: at once without changes, else as the user answers. Another navigation ends the question. */
  mayLeave(): Observable<boolean> {
    this.givenUp.set(false)
    if (!this.any()) return of(true)
    // Read before the dialog holds the page still.
    const place = [this.view?.scrollX ?? 0, this.view?.scrollY ?? 0] as const
    return new Observable<boolean>((leave) => {
      this.answer.set((leaving) => {
        this.givenUp.set(leaving)
        if (!leaving) this.keep(place)
        leave.next(leaving)
        leave.complete()
      })
      return () => {
        this.answer.set(null)
      }
    })
  }

  /**
   * Back moves the browser's history before anything can ask. Staying moves it forward again, which the router takes for
   * a page to show from its top: this returns the user to their place on it.
   */
  private keep([left, top]: readonly [number, number]): void {
    if (this.router.currentNavigation()?.trigger !== 'popstate') return
    this.router.events
      .pipe(
        takeWhile((event: Event) => !(event instanceof NavigationStart)),
        filter((event) => event instanceof Scroll),
        take(1),
      )
      .subscribe(() => {
        // The router's own scrolling listens to the same event, after this.
        queueMicrotask(() => this.view?.scrollTo(left, top))
      })
  }
}

const pathOf = (url: string) => url.split(/[?#]/, 1)[0]

/**
 * Of every staff page: asks before a form with unsaved changes is left. The same address is no leaving: it opens again
 * when the user's permissions changed, and a page they may no longer see must not stay.
 */
export const confirmLeaving: CanDeactivateFn<unknown> = (_page, _route, current, next) =>
  pathOf(current.url) === pathOf(next.url) || inject(UnsavedChanges).mayLeave()

/** Has the user asked before they leave this form while `changed`. Call in the form's injection context. */
export function askBeforeLeaving(changed: () => boolean): void {
  const unsaved = inject(UnsavedChanges)
  inject(DestroyRef).onDestroy(untracked(() => unsaved.add(changed)))
}

/**
 * `askBeforeLeaving` for a form that adds something: it has changes once `values` differ from what the form opened with.
 * Call `saved` with the values that were sent once they are stored, before the form leads on: they are nothing to lose any
 * more, but what was typed meanwhile is.
 */
export function askBeforeLeavingEntry<T>(values: () => T): { saved: (sent: T) => void } {
  const held = () => fingerprintOf(values())
  const settled = signal(untracked(held))
  askBeforeLeaving(() => held() !== settled())
  return {
    saved: (sent) => {
      settled.set(fingerprintOf(sent))
    },
  }
}
