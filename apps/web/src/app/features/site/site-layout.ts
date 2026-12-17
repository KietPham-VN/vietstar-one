import { ChangeDetectionStrategy, Component, computed, type ElementRef, inject, signal, viewChild } from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router'
import { filter } from 'rxjs'
import { LucideMenu, LucideX } from '@lucide/angular'
import { SiteFooter } from './site-footer'
import { STAFF_HOME } from '../../core/routing/public-paths'
import { SkipLink } from '../../shared/ui/skip-link'
import { SiteContact } from './site-data'

const NAV = [
  { to: '/', label: 'Trang chủ', exact: true },
  { to: '/products', label: 'Sản phẩm', exact: false },
  { to: '/contact', label: 'Liên hệ', exact: false },
] as const

/**
 * Public website top bar: brand, navigation and the sign-in link. One row from 1024 px; below, a panel the menu button
 * opens. Below 640 px the sign-in link moves into that panel.
 */
@Component({
  selector: 'vs-site-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, RouterLinkActive, LucideMenu, LucideX],
  host: { class: 'block', '(keydown.escape)': 'closeMenu(true)' },
  styles: `
    .site-header {
      --header-text: var(--on-primary);
      --header-muted: var(--primary-container);
      --header-underline: var(--on-primary);
      --header-focus: var(--on-primary);
      --header-hover: var(--primary-hover);
      background: var(--storefront-brand-surface);
    }
    .site-nav-link {
      color: var(--header-muted);
    }
    .site-nav-link:hover,
    .site-nav-link[aria-current='page'] {
      color: var(--header-text);
    }
    .site-nav-link[aria-current='page'] {
      text-decoration: underline var(--header-underline) 2px;
      text-underline-offset: 5px;
    }
    .site-header-action {
      color: var(--header-text);
    }
    .site-header-action:hover {
      background: var(--header-hover);
    }
    .site-brand:focus-visible,
    .site-nav-link:focus-visible,
    .site-header-action:focus-visible,
    .site-sign-in:focus-visible {
      outline-color: var(--header-focus);
    }
  `,
  template: `
    <header class="site-header block">
      <div class="mx-auto flex max-w-6xl flex-wrap items-center gap-x-2 px-4 lg:grid lg:h-site-bar lg:grid-cols-[1fr_auto_1fr] lg:gap-x-6">
        <a
          routerLink="/"
          class="site-brand flex shrink-0 items-center rounded-sm lg:justify-self-start focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          <img
            src="/images/storefront/vietstar-coffee-logo.png"
            width="122"
            height="121"
            alt="Vietstar Coffee – Trang chủ"
            class="h-14 w-auto rounded-sm"
          />
        </a>
        <div class="ml-auto flex h-site-bar shrink-0 items-center gap-1 lg:order-last lg:ml-0 lg:justify-self-end lg:gap-3">
          <a [routerLink]="staffHome" class="site-sign-in vs-button vs-button-secondary max-sm:hidden">Đăng nhập</a>
          <button
            #toggle
            type="button"
            class="site-header-action vs-button vs-button-sm storefront-icon-button lg:hidden"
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
          class="hidden w-full border-t border-border py-2 lg:block lg:w-auto lg:border-0 lg:py-0"
          [class.hidden]="!open()"
        >
          <nav aria-label="Điều hướng website">
            <ul class="m-0 flex flex-col lg:flex-row lg:gap-1">
              @for (item of nav; track item.to) {
                <li>
                  <a
                    [routerLink]="item.to"
                    routerLinkActive
                    ariaCurrentWhenActive="page"
                    [routerLinkActiveOptions]="{ exact: item.exact }"
                    (click)="closeMenu(false)"
                    class="site-nav-link flex h-control items-center rounded-sm px-3 text-label-lg whitespace-nowrap transition-colors duration-100 ease-out focus-visible:outline-2 focus-visible:-outline-offset-2 lg:px-2"
                    >{{ item.label }}</a
                  >
                </li>
              }
            </ul>
          </nav>
          <!-- Phones keep the bar to the brand and the menu button; staff sign in from the panel. -->
          <a
            [routerLink]="staffHome"
            (click)="closeMenu(false)"
            class="site-nav-link mt-2 flex h-control items-center rounded-sm border-t border-on-primary/20 px-3 text-label-lg focus-visible:outline-2 focus-visible:-outline-offset-2 sm:hidden"
            >Đăng nhập</a
          >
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
  imports: [RouterOutlet, SiteHeader, SiteFooter, SkipLink],
  providers: [SiteContact],
  host: { class: 'vs-storefront flex min-h-svh flex-col bg-background' },
  template: `
    <a
      href="#main"
      vsSkipLink
      class="sr-only z-50 rounded-sm bg-surface px-3 py-2 text-label-lg text-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:outline-2 focus:outline-ring"
      >Chuyển đến nội dung chính</a
    >
    <vs-site-header />
    <main id="main" tabindex="-1" class="w-full flex-1 focus:outline-none">
      <div [class]="home() ? '' : 'mx-auto w-full max-w-6xl px-4 py-8'">
        <router-outlet />
      </div>
    </main>
    <vs-site-footer />
  `,
})
export class SiteLayout {
  private readonly router = inject(Router)
  private readonly navigation = toSignal(this.router.events.pipe(filter((event) => event instanceof NavigationEnd)))
  protected readonly home = computed(() => {
    this.navigation()
    return this.router.url.split(/[?#]/)[0] === '/'
  })
}
