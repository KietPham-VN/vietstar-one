import { ApplicationRef, ChangeDetectionStrategy, Component, provideZonelessChangeDetection, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { texts } from '../../../testing/render-app'
import { SearchSelect, type SearchSelectGroup } from './search-select'

const GROUPS: readonly SearchSelectGroup[] = [
  { label: '', options: [{ value: '', label: 'Tất cả' }] },
  {
    label: 'Kho',
    options: [
      { value: 'received', label: 'Nhập kho' },
      { value: 'moved', label: 'Chuyển kho' },
    ],
  },
  { label: 'Bàn', options: [{ value: 'table', label: 'Tạo bàn' }] },
]

@Component({
  selector: 'vs-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SearchSelect],
  template: `
    <label for="action">Hành động</label>
    <vs-search-select
      controlId="action"
      label="Hành động"
      noMatch="Không có hành động phù hợp"
      [groups]="groups"
      [value]="value()"
      (valueChange)="choose($event)"
    />
  `,
})
class Host {
  readonly groups = GROUPS
  readonly value = signal('')
  readonly chosen: string[] = []
  choose(value: string): void {
    this.chosen.push(value)
    this.value.set(value)
  }
}

describe('SearchSelect', () => {
  const scrolled = vi.fn()

  beforeEach(() => {
    // jsdom lays nothing out.
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled(this.textContent.trim())
    }
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] })
  })
  afterEach(() => {
    scrolled.mockReset()
  })

  function render() {
    const fixture = TestBed.createComponent(Host)
    document.body.append(fixture.nativeElement as HTMLElement)
    const settle = () => TestBed.inject(ApplicationRef).whenStable()
    const field = () => {
      const input = document.getElementById('action')
      if (!(input instanceof HTMLInputElement)) throw new Error('no field')
      return input
    }
    return {
      host: fixture.componentInstance,
      field,
      settle,
      press: async (key: string): Promise<KeyboardEvent> => {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
        field().dispatchEvent(event)
        await settle()
        return event
      },
      write: async (text: string) => {
        field().value = text
        field().dispatchEvent(new Event('input'))
        await settle()
      },
    }
  }
  const options = () => texts(document.body, '[role="option"]')
  /** The option a screen reader is told about. */
  const active = (field: HTMLInputElement) => document.getElementById(field.getAttribute('aria-activedescendant') ?? '')?.textContent.trim()
  const states = (field: HTMLInputElement) =>
    ['aria-expanded', 'aria-controls', 'aria-activedescendant'].map((name) => field.getAttribute(name))

  it('is a combobox that names its list and its active option only while it is open', async () => {
    const { field, settle, press } = render()
    await settle()
    expect(field().getAttribute('role')).toBe('combobox')
    expect(field().getAttribute('aria-autocomplete')).toBe('list')
    expect(field().value).toBe('Tất cả')
    expect(states(field())).toEqual(['false', null, null])

    const opened = await press('ArrowDown')
    expect(opened.defaultPrevented).toBe(true)
    expect(states(field())).toEqual(['true', 'action-list', 'action-option-0'])
    const list = document.getElementById('action-list')
    expect([list?.getAttribute('role'), list?.getAttribute('aria-label')]).toEqual(['listbox', 'Hành động'])
    expect([...(list?.querySelectorAll('[role="group"]') ?? [])].map((group) => group.getAttribute('aria-label'))).toEqual(['Kho', 'Bàn'])
    expect(options()).toEqual(['Tất cả', 'Nhập kho', 'Chuyển kho', 'Tạo bàn'])
    expect(document.querySelectorAll('[aria-selected="true"]')).toHaveLength(1)
  })

  it('moves with the arrows around the ends, keeps the active option in view and chooses with Enter', async () => {
    const { host, field, settle, press } = render()
    await settle()
    field().focus()
    // Closed, Enter is the form's.
    expect((await press('Enter')).defaultPrevented).toBe(false)
    await press('ArrowDown')
    await press('ArrowUp')
    expect(active(field())).toBe('Tạo bàn')
    expect(scrolled).toHaveBeenLastCalledWith('Tạo bàn')
    await press('ArrowDown')
    await press('ArrowDown')
    expect(active(field())).toBe('Nhập kho')
    expect((await press('Enter')).defaultPrevented).toBe(true)
    expect(host.chosen).toEqual(['received'])
    expect(field().value).toBe('Nhập kho')
    expect(document.activeElement).toBe(field())
    expect(field().getAttribute('aria-expanded')).toBe('false')

    // It opens at the choice, and choosing it again changes nothing.
    await press('ArrowUp')
    expect(active(field())).toBe('Nhập kho')
    await press('Enter')
    expect(host.chosen).toEqual(['received'])
  })

  it('finds options without accents, announces how many, and says when there is none', async () => {
    const { host, field, settle, press, write } = render()
    await settle()
    const announced = () => texts(document.body, 'vs-search-select [role="status"]')[0]
    await write('kho')
    expect(options()).toEqual(['Nhập kho', 'Chuyển kho'])
    expect([active(field()), announced()]).toEqual(['Nhập kho', '2 lựa chọn'])

    await write('khong co')
    expect(options()).toEqual([])
    expect(states(field())).toEqual(['false', null, null])
    expect(announced()).toBe('Không có hành động phù hợp')
    expect(texts(document.body, '.cdk-overlay-container p')).toEqual(['Không có hành động phù hợp'])
    // There is nothing to move to or to choose.
    await press('ArrowDown')
    await press('Enter')
    expect(host.chosen).toEqual([])
  })

  it('closes with Escape or when the focus leaves, and keeps the choice', async () => {
    const { host, field, settle, press, write } = render()
    await settle()
    const outside = vi.fn()
    document.body.addEventListener('keydown', outside)
    await write('nhap')
    // The Escape that closes the list does not reach a dialog around it; the next one does.
    await press('Escape')
    expect([field().value, field().getAttribute('aria-expanded')]).toEqual(['Tất cả', 'false'])
    expect(outside).not.toHaveBeenCalled()
    await press('Escape')
    expect(outside).toHaveBeenCalledTimes(1)
    document.body.removeEventListener('keydown', outside)

    await write('nhap')
    expect((await press('Tab')).defaultPrevented).toBe(false)
    field().dispatchEvent(new FocusEvent('blur'))
    await settle()
    expect([field().value, options()]).toEqual(['Tất cả', []])
    expect(host.chosen).toEqual([])
  })

  it('replaces the choice with the first key and keeps every key after it', async () => {
    const { field, settle, press, write } = render()
    const selected = () => field().value.slice(field().selectionStart ?? 0, field().selectionEnd ?? 0)
    await settle()
    field().focus()
    expect(selected()).toBe('Tất cả')
    // The list opens with this key; selecting it would let the next one replace it.
    await write('n')
    expect([field().value, selected()]).toEqual(['n', ''])
    await press('Escape')
    expect(selected()).toBe('Tất cả')
    await write('nhap')
    await press('Enter')
    expect(selected()).toBe('Nhập kho')
  })

  it('leaves the Enter of an input method alone', async () => {
    const { host, field, settle, write } = render()
    await settle()
    await write('nhập')
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
    await settle()
    expect([host.chosen, field().value]).toEqual([[], 'nhập'])
  })

  it('chooses with the pointer without taking the focus from the field', async () => {
    const { host, field, settle } = render()
    await settle()
    field().focus()
    field().click()
    await settle()
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')][2]
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    option?.dispatchEvent(press)
    expect(press.defaultPrevented).toBe(true)
    option?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
    await settle()
    expect(active(field())).toBe('Chuyển kho')
    option?.click()
    await settle()
    expect(host.chosen).toEqual(['moved'])
    expect(document.activeElement).toBe(field())
  })
})
