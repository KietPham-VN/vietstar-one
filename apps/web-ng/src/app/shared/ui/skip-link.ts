import { Directive, DOCUMENT, inject } from '@angular/core'

/**
 * A skip link (`<a href="#main" vsSkipLink>`) that moves focus to its target in
 * place. With `<base href="/">` a bare `#main` resolves to `/#main`, so the
 * browser would leave the current page for the home page instead.
 */
@Directive({
  selector: 'a[vsSkipLink]',
  host: { '(click)': 'skip($event)' },
})
export class SkipLink {
  private readonly document = inject(DOCUMENT)

  protected skip(event: MouseEvent): void {
    const anchor = event.currentTarget as HTMLAnchorElement
    const id = anchor.hash.slice(1)
    const target = id ? this.document.getElementById(id) : null
    if (!target) return
    event.preventDefault()
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1')
    // Focusing scrolls the target into view.
    target.focus()
  }
}
