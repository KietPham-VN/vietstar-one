import { Component, signal } from '@angular/core'
import { type ComponentFixture, TestBed } from '@angular/core/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { provideZorro } from '../../core/ui-config/zorro'
import { dateToDay, DayPicker, dayToDate } from './day-picker'

@Component({
  imports: [DayPicker],
  template: `
    <label for="from">Từ ngày</label>
    <vs-day-picker
      controlId="from"
      [clearable]="clearable()"
      [day]="day()"
      [min]="min()"
      [max]="max()"
      (dayChange)="changes.push($event)"
    />
  `,
})
class Host {
  readonly day = signal('2026-12-10')
  readonly min = signal('')
  readonly max = signal('')
  readonly clearable = signal(true)
  readonly changes: string[] = []
}

async function render(): Promise<{ fixture: ComponentFixture<Host>; field: HTMLInputElement }> {
  TestBed.configureTestingModule({ providers: [provideZorro()] })
  const fixture = TestBed.createComponent(Host)
  document.body.append(fixture.nativeElement as HTMLElement)
  await fixture.whenStable()
  const field = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('#from')
  if (!field) throw new Error('no field')
  return { fixture, field }
}

async function enter(fixture: ComponentFixture<Host>, field: HTMLInputElement, value: string): Promise<void> {
  field.focus()
  field.value = value
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await fixture.whenStable()
  field.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }))
  await fixture.whenStable()
}

const cell = (title: string) => document.querySelector<HTMLElement>(`.ant-picker-dropdown td[title="${title}"]`)

describe('day conversion', () => {
  it('reads a day as local midnight and writes it back', () => {
    const date = dayToDate('2026-02-28')
    expect([date?.getFullYear(), date?.getMonth(), date?.getDate(), date?.getHours()]).toEqual([2026, 1, 28, 0])
    expect(dateToDay(date)).toBe('2026-02-28')
    expect(dateToDay(new Date(2026, 0, 5))).toBe('2026-01-05')
    expect(dayToDate('0026-12-10')?.getFullYear()).toBe(26)
    expect(dateToDay(dayToDate('0026-12-10'))).toBe('0026-12-10')
  })

  it('has no date for an empty, malformed or impossible day', () => {
    for (const day of ['', '10/12/2026', '2026-02-31', '2026-13-01']) expect(dayToDate(day)).toBeNull()
    expect(dateToDay(null)).toBe('')
  })
})

describe('a day the local time zone skipped', () => {
  const zone = process.env['TZ']
  afterEach(() => {
    if (zone === undefined) delete process.env['TZ']
    else process.env['TZ'] = zone
  })

  it('has no date: Samoa went from 29 to 31 December 2011', () => {
    process.env['TZ'] = 'Pacific/Apia'
    expect(dayToDate('2011-12-30')).toBeNull()
    expect(dateToDay(dayToDate('2011-12-31'))).toBe('2011-12-31')
  })
})

describe('DayPicker', () => {
  it('shows the day as dd/mm/yyyy in the labelled field', async () => {
    const { field } = await render()
    expect(field.value).toBe('10/12/2026')
    expect(field.labels?.[0]?.textContent).toBe('Từ ngày')
  })

  it('takes a typed day on Enter, with the calendar in Vietnamese', async () => {
    const { fixture, field } = await render()
    await enter(fixture, field, '19/12/2026')
    expect(fixture.componentInstance.changes).toEqual(['2026-12-19'])
  })

  it.each([
    ['one keystroke', '16/12/2026'],
    ['a day without its zeros', '6/2/2027'],
  ])('takes a typed day when the field is left: %s', async (_, typed) => {
    const { fixture, field } = await render()
    field.focus()
    field.value = typed
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await fixture.whenStable()
    field.blur()
    await fixture.whenStable()
    expect(fixture.componentInstance.changes).toEqual([typed === '6/2/2027' ? '2027-02-06' : '2026-12-16'])
  })

  it.each(['31/02/2026', '16/12', '21/12/2026'])('keeps the day when what was typed cannot be taken: %s', async (typed) => {
    const { fixture, field } = await render()
    fixture.componentInstance.max.set('2026-12-20')
    await fixture.whenStable()
    field.focus()
    field.value = typed
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await fixture.whenStable()
    field.blur()
    await fixture.whenStable()
    expect(fixture.componentInstance.changes).toEqual([])
    expect(field.value).toBe('10/12/2026')
  })

  it('takes a day clicked in the calendar, but not one outside the limits', async () => {
    const { fixture, field } = await render()
    fixture.componentInstance.min.set('2026-12-05')
    fixture.componentInstance.max.set('2026-12-20')
    await fixture.whenStable()
    field.click()
    await fixture.whenStable()
    expect(document.querySelector('.ant-picker-dropdown th')?.textContent.trim()).toBe('Th 2')
    expect(cell('04/12/2026')?.getAttribute('aria-disabled')).toBe('true')
    expect(cell('21/12/2026')?.getAttribute('aria-disabled')).toBe('true')
    cell('04/12/2026')?.click()
    cell('15/12/2026')?.click()
    await fixture.whenStable()
    expect(fixture.componentInstance.changes).toEqual(['2026-12-15'])
  })

  it('clears an emptied field on Enter when it may be cleared', async () => {
    const { fixture, field } = await render()
    await enter(fixture, field, '')
    expect(fixture.componentInstance.changes).toEqual([''])
  })

  it('keeps the day when the field may not be cleared', async () => {
    const { fixture, field } = await render()
    fixture.componentInstance.clearable.set(false)
    await fixture.whenStable()
    await enter(fixture, field, '')
    expect(fixture.componentInstance.changes).toEqual([])
    expect((fixture.nativeElement as HTMLElement).querySelector('.ant-picker-clear')).toBeNull()
  })
})
