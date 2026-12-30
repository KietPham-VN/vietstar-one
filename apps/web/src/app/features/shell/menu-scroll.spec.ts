import { Component, viewChild } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { provideRouter, Router, RouterLink, RouterLinkActive } from '@angular/router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MenuScroll } from './menu-scroll'

const HEIGHT = 200
const ITEM = 40
const PAGES = Array.from({ length: 10 }, (_, index) => `p${String(index)}`)

@Component({
  imports: [MenuScroll, RouterLink, RouterLinkActive],
  template: `<nav vsMenuScroll>
    <div>
      @for (page of pages; track page) {
        <a [routerLink]="'/' + page" routerLinkActive ariaCurrentWhenActive="page">{{ page }}</a>
      }
    </div>
  </nav>`,
})
class Menu {
  readonly pages = PAGES
  readonly scroll = viewChild.required(MenuScroll)
}

// jsdom has no layout: ten rows of 40 px in a menu of 200 px, and an observer the test sets off.
describe('MenuScroll', () => {
  const observers: { report: () => void; parts: Element[] }[] = []

  beforeEach(() => {
    observers.length = 0
    vi.stubGlobal(
      'ResizeObserver',
      class {
        readonly parts: Element[] = []
        constructor(report: () => void) {
          observers.push({ report, parts: this.parts })
        }
        observe = (part: Element) => this.parts.push(part)
        disconnect = () => (this.parts.length = 0)
      },
    )
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  async function menu(page: string) {
    TestBed.configureTestingModule({ providers: [provideRouter(PAGES.map((path) => ({ path, children: [] })))] })
    const fixture = TestBed.createComponent(Menu)
    const nav = (fixture.nativeElement as HTMLElement).querySelector('nav')
    if (!nav) throw new Error('no menu')
    const size = { frame: HEIGHT }
    Object.defineProperties(nav, { scrollHeight: { value: PAGES.length * ITEM }, clientHeight: { get: () => size.frame } })
    nav.getBoundingClientRect = () => new DOMRect(0, 0, 100, size.frame)
    const open = async (path: string) => {
      await TestBed.inject(Router).navigateByUrl(`/${path}`)
      await fixture.whenStable()
    }
    fixture.autoDetectChanges()
    nav.querySelectorAll('a').forEach((item, index) => {
      item.getBoundingClientRect = () => new DOMRect(0, index * ITEM - nav.scrollTop, 100, ITEM)
    })
    await open(page)
    return { fixture, nav, open, size, more: () => fixture.componentInstance.scroll().more() }
  }

  it('brings the open page into view, with a little of the next item', async () => {
    const { nav, more } = await menu('p6')
    // Row 6 ends at 280 px: 80 px below the menu's 200 px, and 12 px of the next.
    expect(nav.scrollTop).toBe(92)
    expect(more()).toBe(true)
  })

  it('does not move for an item in view, and goes back up for one above', async () => {
    const { nav, open } = await menu('p6')
    await open('p4')
    expect(nav.scrollTop).toBe(92)
    await open('p1')
    expect(nav.scrollTop).toBe(28)
  })

  it('stays where it is for a page the menu does not list', async () => {
    const { nav, open } = await menu('p6')
    TestBed.inject(Router).resetConfig([{ path: '**', children: [] }])
    await open('other')
    expect(nav.scrollTop).toBe(92)
  })

  it('tells whether more is below, as the menu scrolls', async () => {
    const { nav, more } = await menu('p0')
    expect(more()).toBe(true)
    nav.scrollTop = PAGES.length * ITEM - HEIGHT
    nav.dispatchEvent(new Event('scroll'))
    expect(more()).toBe(false)
  })

  it('follows the size of the menu and of its sections, until it is gone', async () => {
    const { fixture, nav, size, more } = await menu('p4')
    expect(nav.scrollTop).toBe(0)
    const [observer] = observers
    expect(observer?.parts).toEqual([nav, nav.firstElementChild])
    size.frame = 120
    observer?.report()
    expect(nav.scrollTop).toBe(92)
    size.frame = 400
    observer?.report()
    expect(more()).toBe(false)
    fixture.destroy()
    expect(observer?.parts).toEqual([])
  })
})
