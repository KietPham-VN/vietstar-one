import { afterNextRender, DestroyRef, Directive, ElementRef, inject, Injector, signal } from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { NavigationEnd, Router } from '@angular/router'

/** How much of the next item shows beyond the open page's when the menu scrolled to it. */
const MARGIN = 12

/**
 * On the menu, whose first child holds its sections: brings the open page's item into view when the application opens,
 * after every navigation and when the menu or the window changes size, and tells whether more is below. An item already
 * in view never moves the menu.
 */
@Directive({ selector: 'nav[vsMenuScroll]', exportAs: 'vsMenuScroll', host: { '(scroll)': 'measure()' } })
export class MenuScroll {
  readonly more = signal(false)
  private readonly menu = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement

  constructor() {
    const injector = inject(Injector)
    // Once the links know the new page (`aria-current`).
    const afterRender = (act: () => void) => afterNextRender(act, { injector })
    inject(Router)
      .events.pipe(takeUntilDestroyed())
      .subscribe((event) => {
        if (event instanceof NavigationEnd) {
          afterRender(() => {
            this.reveal()
          })
        }
      })
    // Reports the sizes once at the start too.
    const sizes = new ResizeObserver(() => {
      this.reveal()
    })
    afterRender(() => {
      for (const part of [this.menu, ...this.menu.children]) sizes.observe(part)
    })
    inject(DestroyRef).onDestroy(() => {
      sizes.disconnect()
    })
  }

  protected measure(): void {
    this.more.set(this.menu.scrollHeight - this.menu.clientHeight - this.menu.scrollTop > 1)
  }

  private reveal(): void {
    const item = this.menu.querySelector('[aria-current="page"]')?.getBoundingClientRect()
    const frame = this.menu.getBoundingClientRect()
    if (item && item.top < frame.top) this.menu.scrollTop -= frame.top - item.top + MARGIN
    else if (item && item.bottom > frame.bottom) this.menu.scrollTop += item.bottom - frame.bottom + MARGIN
    this.measure()
  }
}
