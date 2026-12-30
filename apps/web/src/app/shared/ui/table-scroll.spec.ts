import { Component, provideZonelessChangeDetection } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { NzTableModule } from 'ng-zorro-antd/table'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TableScroll } from './table-scroll'

@Component({
  imports: [NzTableModule, TableScroll],
  template: `
    <vs-table-scroll>
      <nz-table #t [nzData]="rows" [nzFrontPagination]="false" [nzShowPagination]="false">
        <caption class="sr-only">
          Người dùng
        </caption>
        <tbody>
          @for (row of t.data; track row) {
            <tr>
              <td>{{ row }}</td>
            </tr>
          }
        </tbody>
      </nz-table>
    </vs-table-scroll>
  `,
})
class Page {
  readonly rows = ['An']
}

describe('vs-table-scroll', () => {
  const watched = new Map<Element, () => void>()

  beforeEach(() => {
    watched.clear()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly resized: () => void) {}
        observe = (element: Element) => watched.set(element, this.resized)
        disconnect = () => {
          for (const [element, resized] of watched) if (resized === this.resized) watched.delete(element)
        }
      },
    )
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  async function open() {
    const fixture = TestBed.createComponent(Page)
    await fixture.whenStable()
    const root = fixture.nativeElement as HTMLElement
    const [frame, table] = [root.querySelector('vs-table-scroll > div'), root.querySelector('table')]
    if (!frame || !table) throw new Error('no table')
    /** jsdom has no layout: the frame is 300 px wide, and `changed` tells of the table's new width. */
    const size = async (content: number, scrolled = 0, changed: Element = table) => {
      Object.defineProperties(frame, {
        clientWidth: { configurable: true, value: 300 },
        scrollWidth: { configurable: true, value: content },
        scrollLeft: { configurable: true, value: scrolled },
      })
      if (scrolled) frame.dispatchEvent(new Event('scroll'))
      else watched.get(changed)?.()
      await fixture.whenStable()
    }
    const edges = () => [...root.querySelectorAll('[data-more]')].map((edge) => edge.getAttribute('data-more'))
    return { fixture, frame, size, edges }
  }

  it('leaves a table that fits alone', async () => {
    const { frame, size, edges } = await open()
    await size(301)
    expect(frame.getAttributeNames().filter((name) => name !== 'class')).toEqual([])
    expect(edges()).toEqual([])
  })

  it('is a region the keyboard reaches, named after the table, once the table is wider', async () => {
    const { frame, size } = await open()
    await size(700)
    expect(frame.getAttribute('role')).toBe('region')
    expect(frame.getAttribute('tabindex')).toBe('0')
    expect(frame.getAttribute('aria-label')).toBe('Người dùng')
    await size(300, 0, frame)
    expect(frame.getAttribute('role')).toBeNull()
  })

  it('shows at which edge more is hidden while it scrolls', async () => {
    const { size, edges } = await open()
    await size(700)
    expect(edges()).toEqual(['after'])
    await size(700, 200)
    expect(edges()).toEqual(['before', 'after'])
    await size(700, 400)
    expect(edges()).toEqual(['before'])
  })

  it('stops watching with the page', async () => {
    const { fixture, frame } = await open()
    expect(watched.has(frame)).toBe(true)
    fixture.destroy()
    expect(watched.has(frame)).toBe(false)
  })
})
