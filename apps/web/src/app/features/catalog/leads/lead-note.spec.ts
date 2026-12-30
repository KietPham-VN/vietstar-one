import { create } from '@bufbuild/protobuf'
import { type Lead, LeadSchema } from '@vietstar/api-client/catalog/leads'
import { provideZonelessChangeDetection } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { byText } from '../../../../testing/render-app'
import { LeadNote } from './lead-row'

const lead = (note: string): Lead => create(LeadSchema, { id: 'l-1', name: 'Vũ Hà', note })

describe('vs-lead-note', () => {
  /** How many lines the note takes at the width it has; two show while it is closed. */
  let lines = 1
  let resized: (() => void) | undefined

  beforeEach(() => {
    lines = 1
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized = callback
        }
        observe = () => undefined
        disconnect = () => undefined
      },
    )
    // jsdom has no layout.
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => lines * 20)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return (this.classList.contains('line-clamp-2') ? Math.min(lines, 2) : lines) * 20
    })
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function open(note: string) {
    const fixture = TestBed.createComponent(LeadNote)
    fixture.componentRef.setInput('lead', lead(note))
    await fixture.whenStable()
    const root = fixture.nativeElement as HTMLElement
    const button = () => root.querySelector('button')?.textContent.trim()
    const press = async () => {
      byText(root, 'button', /nhu cầu của Vũ Hà$/).click()
      await fixture.whenStable()
    }
    const resize = async (now: number) => {
      lines = now
      resized?.()
      await fixture.whenStable()
    }
    return { fixture, root, button, press, resize }
  }

  it('offers the rest only where two lines hide a part, at every width', async () => {
    lines = 2
    const { button, resize } = await open('Cần tư vấn máy pha hai group cho quán mới mở ở Quận 1, kèm máy xay và bộ lọc nước.')
    expect(button()).toBeUndefined()
    await resize(3)
    expect(button()).toBe('Xem thêm')
    await resize(2)
    expect(button()).toBeUndefined()
  })

  it('opens the whole note and closes it again', async () => {
    lines = 4
    const { root, button, press, resize } = await open('Dài')
    await press()
    expect(button()).toBe('Thu gọn')
    expect(root.querySelector('.line-clamp-2')).toBeNull()
    // Wider while open: it can be closed, and then has nothing more to show.
    await resize(2)
    expect(button()).toBe('Thu gọn')
    await press()
    expect(button()).toBeUndefined()
  })

  it('looks again at another note, and says when there is none', async () => {
    lines = 3
    const { fixture, root, button } = await open('Dài')
    expect(button()).toBe('Xem thêm')
    lines = 1
    fixture.componentRef.setInput('lead', lead('Ngắn'))
    await fixture.whenStable()
    expect(button()).toBeUndefined()
    fixture.componentRef.setInput('lead', lead(''))
    await fixture.whenStable()
    expect(root.textContent).toContain('Không ghi nhu cầu')
  })
})
