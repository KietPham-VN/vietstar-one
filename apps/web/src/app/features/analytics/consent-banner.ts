import { ChangeDetectionStrategy, Component, computed, DOCUMENT, effect, inject } from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import { NavigationEnd, Router, RouterLink } from '@angular/router'
import { filter } from 'rxjs'
import { isWebsitePath } from '../../core/routing/public-paths'
import { type AnalyticsChoice, AnalyticsConsent } from './analytics-consent'
import { pagePath } from './page-path'

/**
 * Asks once whether the visit may be measured. It covers nothing the visitor needs: it stands above the contact bar of
 * a phone, the page gets room below for it, and the page works the same without an answer. It is the first thing in the
 * document, so the keyboard reaches it first; both answers are one press away and look the same.
 */
@Component({
  selector: 'vs-consent-banner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    @if (asking()) {
      <section
        aria-labelledby="analytics-question"
        class="vs-storefront fixed inset-x-0 bottom-0 z-40 border-t border-border-strong bg-surface max-sm:in-[body:has([data-testid=mobile-contact-bar])]:bottom-19"
      >
        <div class="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:gap-6">
          <p id="analytics-question" class="flex-1 text-body-sm text-foreground">
            Cho phép Vietstar dùng Google Analytics để biết trang nào được xem nhiều và cải thiện website? Chỉ bật khi bạn đồng ý.
            <a routerLink="/privacy" class="text-primary underline underline-offset-4">Thông tin về quyền riêng tư</a>
          </p>
          <div class="grid grid-cols-2 gap-2">
            <button type="button" class="vs-button vs-button-secondary" (click)="answer('denied')">Từ chối</button>
            <button type="button" class="vs-button vs-button-secondary" (click)="answer('granted')">Đồng ý</button>
          </div>
        </div>
      </section>
    }
  `,
})
export class ConsentBanner {
  private readonly consent = inject(AnalyticsConsent)
  private readonly router = inject(Router)
  private readonly document = inject(DOCUMENT)
  private readonly navigation = toSignal(this.router.events.pipe(filter((event) => event instanceof NavigationEnd)))
  /** On the website only, and not over the page that explains it and has the same buttons. */
  protected readonly asking = computed(() => {
    this.navigation()
    const path = pagePath(this.router)
    return this.consent.choice() === undefined && isWebsitePath(path) && path !== '/privacy'
  })

  constructor() {
    // Room for the banner: the end of the page, and whatever the keyboard focuses, can scroll clear of it.
    effect(() => {
      const room = this.asking() ? '13rem' : ''
      const { style } = this.document.body
      style.paddingBottom = room
      // The reset makes the body as high as the screen, which leaves its padding under the page instead of below it.
      style.height = room && 'auto'
      this.document.documentElement.style.scrollPaddingBottom = room
    })
  }

  protected answer(choice: AnalyticsChoice): void {
    this.consent.choose(choice)
    // The button that had the focus is gone.
    this.document.getElementById('main')?.focus({ preventScroll: true })
  }
}
