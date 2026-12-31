import { signal } from '@angular/core'
import { NAV_SECTIONS } from './navigation'

const KEY = 'vietstar.sidebar-open'

/**
 * The open sections of the sidebar, by title. All are folded at first; what somebody opens stays open in this tab, a
 * reload included, and a new tab starts folded again: kept for longer, every section would end up open.
 */
export class OpenSections {
  private readonly titles = signal<ReadonlySet<string>>(
    new Set(typeof sessionStorage === 'undefined' ? [] : sessionStorage.getItem(KEY)?.split('\n')),
  )

  has(title: string): boolean {
    return this.titles().has(title)
  }

  toggle(title: string): void {
    const titles = new Set(this.titles())
    if (!titles.delete(title)) titles.add(title)
    this.titles.set(titles)
    sessionStorage.setItem(KEY, [...titles].join('\n'))
  }

  /** Opens the section that holds the page at `pathname`, so the menu shows where somebody is. */
  reveal(pathname: string): void {
    const title = sectionOf(pathname)
    if (title && !this.has(title)) this.toggle(title)
  }
}

/** The title of the section with the page at `pathname` or the list above it. */
export function sectionOf(pathname: string): string | undefined {
  return NAV_SECTIONS.find(({ items }) => items.some(({ to }) => pathname === to || pathname.startsWith(`${to}/`)))?.title
}
