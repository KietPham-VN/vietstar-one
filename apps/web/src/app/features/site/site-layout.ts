import { ChangeDetectionStrategy, Component, computed, type ElementRef, signal, viewChild } from '@angular/core'
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router'
import { LucideLogIn, LucideMenu, LucideX } from '@lucide/angular'
import { STAFF_HOME } from '../../core/routing/public-paths'
import { SkipLink } from '../../shared/ui/skip-link'
import { injectSiteContact, SiteContact } from './site-data'

const NAV = [
  { to: '/', label: 'Trang chủ', exact: true },
  { to: '/products', label: 'Sản phẩm', exact: false },
  { to: '/contact', label: 'Liên hệ', exact: false },
] as const

/** Public website top bar: brand, navigation and the sign-in link. One row from 768 px; below, a panel the menu button opens. */
@Component({
  selector: 'vs-site-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, RouterLinkActive, LucideLogIn, LucideMenu, LucideX],
  host: { class: 'block', '(keydown.escape)': 'closeMenu(true)' },
  template: `
    <header class="block border-b border-border bg-surface">
      <div class="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 px-4 md:h-14 md:flex-nowrap">
        <a
          routerLink="/"
          class="flex shrink-0 items-center gap-2.5 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <span
            aria-hidden="true"
            class="flex size-8 shrink-0 items-center justify-center rounded-sm bg-primary font-mono text-label-lg text-on-primary"
            >V</span
          >
          <span class="leading-tight whitespace-nowrap">
            <span class="block text-headline-sm text-foreground">Vietstar</span>
            <span class="block text-label-sm text-muted uppercase">Thiết bị cà phê</span>
          </span>
        </a>
        <div class="ml-auto flex h-14 shrink-0 items-center gap-1 md:order-last">
          <a [routerLink]="staffHome" class="vs-button vs-button-ghost vs-button-sm">
            <svg lucideLogIn></svg>
            <span class="hidden lg:inline">Đăng nhập</span>
            <span class="sr-only lg:hidden">Đăng nhập</span>
          </a>
          <button
            #toggle
            type="button"
            class="vs-button vs-button-ghost vs-button-sm md:hidden"
            aria-label="Menu điều hướng"
            [attr.aria-expanded]="open()"
            aria-controls="site-navigation-panel"
            (click)="open.set(!open())"
          >
            @if (open()) {
              <svg lucideX></svg>
            } @else {
              <svg lucideMenu></svg>
            }
          </button>
        </div>
        <!-- hidden is also static: hydrating this lazy route writes the static classes one change detection before the
             binding, and without it the closed menu would show for a frame. -->
        <div
          id="site-navigation-panel"
          class="hidden w-full border-t border-border py-2 md:block md:w-auto md:shrink-0 md:border-0 md:py-0"
          [class.hidden]="!open()"
        >
          <nav aria-label="Điều hướng website">
            <ul class="flex flex-col md:flex-row md:gap-1">
              @for (item of nav; track item.to) {
                <li>
                  <a
                    [routerLink]="item.to"
                    routerLinkActive
                    ariaCurrentWhenActive="page"
                    [routerLinkActiveOptions]="{ exact: item.exact }"
                    (click)="closeMenu(false)"
                    class="flex h-11 items-center border-l-2 border-transparent px-3 text-label-lg whitespace-nowrap text-muted transition-colors duration-100 ease-out hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring md:-mb-px md:h-14 md:border-b-2 md:border-l-0 md:px-2 aria-[current=page]:border-primary aria-[current=page]:text-foreground"
                    >{{ item.label }}</a
                  >
                </li>
              }
            </ul>
          </nav>
        </div>
      </div>
    </header>
  `,
})
export class SiteHeader {
  protected readonly nav = NAV
  protected readonly staffHome = STAFF_HOME
  protected readonly open = signal(false)
  private readonly toggle = viewChild.required<ElementRef<HTMLButtonElement>>('toggle')

  protected closeMenu(returnFocus: boolean): void {
    if (!this.open()) return
    this.open.set(false)
    if (returnFocus) this.toggle().nativeElement.focus()
  }
}

/** Public website frame: skip link, brand, navigation and a footer with the contact details. */
@Component({
  selector: 'vs-site-layout',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet, RouterLink, SiteHeader, SkipLink],
  providers: [SiteContact],
  host: { class: 'flex min-h-svh flex-col bg-background' },
  template: `
    <a
      href="#main"
      vsSkipLink
      class="sr-only z-50 rounded-sm bg-surface px-3 py-2 text-label-lg text-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:outline-2 focus:outline-ring"
      >Chuyển đến nội dung chính</a
    >
    <vs-site-header />
    <main id="main" tabindex="-1" class="mx-auto w-full max-w-6xl flex-1 px-4 py-8 focus:outline-none">
      <router-outlet />
    </main>
    <footer class="border-t border-border bg-surface">
      <div class="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-5 text-body-sm text-muted">
        <p>© {{ year }} Vietstar</p>
        @if (footerLine()) {
          <p class="tabular-nums">{{ footerLine() }}</p>
        }
        <a routerLink="/contact" class="text-primary underline-offset-2 hover:underline">Liên hệ</a>
      </div>
    </footer>
  `,
})
export class SiteLayout {
  private readonly contact = injectSiteContact()
  protected readonly year = new Date().getFullYear()
  protected readonly footerLine = computed(() => {
    const c = this.contact.data()?.contact
    return [c?.companyName, c?.phone, c?.email].filter(Boolean).join(' · ')
  })
}
