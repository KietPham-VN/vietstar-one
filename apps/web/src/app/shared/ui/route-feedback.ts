import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  Directive,
  DOCUMENT,
  effect,
  ElementRef,
  inject,
  Injector,
  signal,
  untracked,
} from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router'
import { changedPage, pathOf, RouteProgress } from '../../core/routing/route-progress'
import { DocumentMeta } from '../../core/seo/document-meta'

/**
 * The feedback of moving between pages, once for the whole application: a line at the top of the window while the page
 * opens, and for assistive technology what is being opened and then the new page's title. When the link that was used
 * left with the old page, focus moves to the new page's main region instead of being lost.
 */
@Component({
  selector: 'vs-route-feedback',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Not role="status": pages own the statuses, this only names the page.
  template: `
    @if (pending()) {
      <div class="vs-route-line" data-testid="route-pending" aria-hidden="true"></div>
    }
    <p class="sr-only" aria-live="polite" data-testid="route-announcement">{{ pending() ? 'Đang mở trang…' : opened() }}</p>
  `,
})
export class RouteFeedback {
  private readonly document = inject(DOCUMENT)
  private readonly injector = inject(Injector)
  private readonly progress = inject(RouteProgress)
  protected readonly pending = computed(() => this.progress.pendingPath() !== undefined)
  /** The title of the page last opened by a navigation; empty until then, since a loaded document names itself. */
  protected readonly opened = signal('')
  /** A page was opened whose title is not written yet: a website page writes it once its data has loaded. */
  private untitled = false

  constructor() {
    const router = inject(Router)
    router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (!(event instanceof NavigationEnd) || !changedPage(router.lastSuccessfulNavigation())) return
      this.untitled = true
      this.opened.set('')
      this.keepFocus()
    })
    const meta = inject(DocumentMeta)
    effect(() => {
      const { text } = meta.title()
      if (!this.untitled) return
      this.untitled = false
      untracked(() => {
        this.opened.set(text)
      })
    })
  }

  private keepFocus(): void {
    afterNextRender(
      () => {
        const focused = this.document.activeElement
        if (focused && focused !== this.document.body) return
        // The router restores the scroll position; focusing must not move it.
        this.document.getElementById('main')?.focus({ preventScroll: true })
      },
      { injector: this.injector },
    )
  }
}

/** Marks a frame's navigation link while its page opens; `aria-current` stays on the page shown until then. */
@Directive({
  selector: 'a[vsPendingLink]',
  host: { '[attr.data-pending]': 'pending() ? "" : null' },
})
export class PendingLink {
  private readonly link = inject(RouterLink)
  private readonly progress = inject(RouteProgress)
  protected readonly pending = computed(() => {
    const path = this.progress.pendingPath()
    const target = path === undefined ? null : this.link.urlTree
    return target !== null && pathOf(target) === path
  })
}

/**
 * On a frame's outlet: fades a newly opened page in, inside the frame. Only the new page is animated; the old one is
 * gone, so nothing of it stays on screen after a sign-out or an access change. The first page is never animated, and
 * the outlet creates no page when only the query or fragment changes.
 */
@Directive({ selector: '[vsRouteReveal]' })
export class RouteReveal {
  constructor() {
    const router = inject(Router)
    const outlet = inject<ElementRef<HTMLElement>>(ElementRef)
    inject(RouterOutlet)
      .activateEvents.pipe(takeUntilDestroyed())
      .subscribe(() => {
        const navigation = router.currentNavigation() ?? router.lastSuccessfulNavigation()
        // The outlet puts the page right after itself.
        if (navigation?.previousNavigation) outlet.nativeElement.nextElementSibling?.classList.add('vs-route-reveal')
      })
  }
}
