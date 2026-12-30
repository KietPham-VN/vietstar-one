import { Component, provideZonelessChangeDetection, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { beforeEach, describe, expect, it } from 'vitest'
import { byText } from '../../../testing/render-app'
import { ListStatus } from './list-status'
import { MoreFilters } from './more-filters'

@Component({
  imports: [ListStatus, MoreFilters],
  template: `
    <div role="search">
      <vs-more-filters [count]="count()" [attention]="wrong()"><input aria-label="Từ ngày" /></vs-more-filters>
      <vs-list-status count="" [filtered]="true" />
    </div>
  `,
})
class Bar {
  readonly count = signal(0)
  readonly wrong = signal(false)
}

describe('vs-more-filters', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] })
  })

  async function open() {
    const fixture = TestBed.createComponent(Bar)
    await fixture.whenStable()
    const root = fixture.nativeElement as HTMLElement
    document.body.append(root)
    const button = root.querySelector<HTMLElement>('vs-more-filters button')
    const field = root.querySelector('input')
    if (!button || !field) throw new Error('no filters')
    const expanded = () => button.getAttribute('aria-expanded')
    const settled = () => fixture.whenStable()
    return { bar: fixture.componentInstance, root, button, field, expanded, settled }
  }
  const words = (element: HTMLElement) => element.textContent.replace(/\s+/g, ' ').trim()

  it('says how many filters are in use', async () => {
    const { bar, button, settled } = await open()
    expect(words(button)).toBe('Bộ lọc')
    bar.count.set(2)
    await settled()
    expect(words(button)).toBe('Bộ lọc (2 đang dùng)')
  })

  it('shows and hides the fields it names, which stay with what is typed', async () => {
    const { root, button, field, expanded, settled } = await open()
    const fields = root.querySelector(`[id="${button.getAttribute('aria-controls') ?? ''}"]`)
    expect(fields?.contains(field)).toBe(true)
    expect(fields?.classList).toContain('max-sm:hidden')
    field.value = '20/12'
    button.click()
    await settled()
    expect(expanded()).toBe('true')
    expect(fields?.classList).not.toContain('max-sm:hidden')
    button.click()
    await settled()
    expect(expanded()).toBe('false')
    expect(root.querySelector('input')).toBe(field)
    expect(field.value).toBe('20/12')
  })

  it('opens for a filter to correct and stays open once it is right', async () => {
    const { bar, button, expanded, settled } = await open()
    bar.wrong.set(true)
    await settled()
    expect(expanded()).toBe('true')
    bar.wrong.set(false)
    await settled()
    expect(expanded()).toBe('true')
    button.click()
    await settled()
    expect(expanded()).toBe('false')
  })

  it('takes the focus of a pressed reset when no filter is in sight', async () => {
    const { root, button, field } = await open()
    byText(root, 'button', 'Xóa bộ lọc').click()
    expect(document.activeElement).toBe(field)
    // As a field that is not drawn, which jsdom does not know, a disabled one takes no focus.
    field.blur()
    field.disabled = true
    byText(root, 'button', 'Xóa bộ lọc').click()
    expect(document.activeElement).toBe(button)
  })
})
