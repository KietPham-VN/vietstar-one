import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryState } from './query-state'
import { TablePlaceholder } from './table-placeholder'

const pending = signal(true)
const refetch = vi.fn()

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [QueryState, TablePlaceholder],
  template: `
    <vs-query-state [query]="query" [loading]="shape" loadingLabel="Đang tải tồn kho…">
      <ng-template><p data-content>Nội dung</p></ng-template>
    </vs-query-state>
    <ng-template #shape>
      <vs-table-placeholder [rows]="2" [columns]="columns" />
    </ng-template>
  `,
})
class Host {
  protected readonly query = { isPending: pending, isError: signal(false), error: signal<unknown>(undefined), refetch }
  protected readonly columns = [
    { title: 'Nguyên liệu', lines: ['h-5 w-32', 'h-4 w-20'] },
    { title: 'Tồn kho', lines: ['h-5 w-20'], end: true },
  ]
}

function render() {
  TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] })
  const fixture = TestBed.createComponent(Host)
  // Not whenStable(): its scheduler waits for the timers this test holds.
  fixture.detectChanges()
  const root = fixture.nativeElement as HTMLElement
  const pass = async (milliseconds: number) => {
    await vi.advanceTimersByTimeAsync(milliseconds)
    fixture.detectChanges()
  }
  return { root, pass, status: () => root.querySelector('[role="status"]')?.textContent }
}

describe('the loading frame', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    pending.set(true)
    refetch.mockReset()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows the shape of the page at once, out of reach of assistive technology and the keyboard', () => {
    const { root } = render()
    const shape = root.querySelector('vs-loading-frame [aria-hidden="true"][inert]')
    expect([...(shape?.querySelectorAll('th') ?? [])].map((cell) => cell.textContent)).toEqual(['Nguyên liệu', 'Tồn kho'])
    // Two rows, with a bar for each line of their cells, as settle() in e2e/a11y.ts expects of loading markup.
    expect(shape?.querySelectorAll('tbody .vs-skeleton')).toHaveLength(6)
    expect(root.querySelector('button')).toBeNull()
  })

  it('announces only a wait that lasts, and shows the content as soon as it is there', async () => {
    const { root, pass, status } = render()
    expect(status()).toBe('')
    await pass(299)
    expect(status()).toBe('')
    await pass(1)
    expect(status()).toBe('Đang tải tồn kho…')
    pending.set(false)
    await pass(0)
    expect(root.querySelector('[data-content]')).not.toBeNull()
    expect(root.querySelector('vs-loading-frame')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('explains a long wait and asks again without letting go of the placeholders or the focus', async () => {
    const { root, pass, status } = render()
    await pass(8_000)
    expect(status()).toContain('lâu hơn thường lệ')
    const again = root.querySelector('button')
    again?.focus()
    again?.click()
    await pass(0)
    expect(refetch).toHaveBeenCalledTimes(1)
    expect(status()).toBe('Đang tải tồn kho…')
    expect(document.activeElement).toBe(again)
    expect(root.querySelectorAll('.vs-skeleton')).toHaveLength(6)
    await pass(8_000)
    expect(status()).toContain('lâu hơn thường lệ')
  })
})
