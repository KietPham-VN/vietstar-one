import { Component, signal, type Type } from '@angular/core'
import { type ComponentFixture, TestBed } from '@angular/core/testing'
import { form, FormField } from '@angular/forms/signals'
import { describe, expect, it } from 'vitest'
import { provideZorro } from '../../core/ui-config/zorro'
import { DateTimePicker, readDateTime } from './date-time-picker'

@Component({
  imports: [DateTimePicker],
  template: `
    <label for="at">Thời điểm nhận hàng</label>
    <vs-date-time-picker
      controlId="at"
      timeLabel="Giờ nhận hàng"
      max="2026-12-24T18:00"
      [clearable]="clearable()"
      [invalid]="invalid()"
      [describedBy]="invalid() ? 'why' : null"
      [(value)]="value"
    />
  `,
})
class Host {
  readonly value = signal('2026-12-10T08:05')
  readonly clearable = signal(false)
  readonly invalid = signal(false)
}

@Component({
  imports: [DateTimePicker, FormField],
  template: `<vs-date-time-picker controlId="at" timeLabel="Giờ hết hạn" [formField]="model.at" />`,
})
class InSignalForm {
  readonly values = signal({ at: '2026-12-10T08:05' })
  readonly model = form(this.values)
}

async function render<T>(host: Type<T>) {
  TestBed.configureTestingModule({ providers: [provideZorro()] })
  const fixture = TestBed.createComponent(host)
  const root = fixture.nativeElement as HTMLElement
  document.body.append(root)
  await fixture.whenStable()
  const [day, time] = root.querySelectorAll('input')
  if (!day || !time) throw new Error('no fields')
  return { fixture, host: fixture.componentInstance, day, time }
}

/** Types over the whole field and leaves it. */
async function enter(fixture: ComponentFixture<unknown>, field: HTMLInputElement, text: string): Promise<void> {
  field.focus()
  field.value = text
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await fixture.whenStable()
  field.blur()
  await fixture.whenStable()
}

describe('readDateTime', () => {
  it('reads a complete day and time in the zone of the device', () => {
    expect(readDateTime('2026-12-24T17:58')).toEqual(new Date(2026, 11, 24, 17, 58))
  })

  it.each([
    '',
    'T17:58',
    '2026-12-24T',
    '2026-12-24T25:99',
    '2026-12-23T24:00',
    '2026-12-24T17:58Z',
    '2026-02-31T08:00',
    '24/12/2026 17:58',
  ])('reads nothing from "%s"', (value) => {
    expect(readDateTime(value)).toBeUndefined()
  })
})

describe('DateTimePicker', () => {
  it('shows dd/mm/yyyy and 24 hours, each part under its own name', async () => {
    const { host, fixture, day, time } = await render(Host)
    host.value.set('2026-12-03T21:08')
    await fixture.whenStable()
    expect([day.value, time.value]).toEqual(['03/12/2026', '21:08'])
    expect([day, time].map((field) => field.labels?.[0]?.textContent)).toEqual(['Thời điểm nhận hàng', 'Giờ nhận hàng'])
  })

  it('takes a typed day and a typed time, each keeping the other', async () => {
    const { host, fixture, day, time } = await render(Host)
    await enter(fixture, day, '9/12/2026')
    expect(host.value()).toBe('2026-12-09T08:05')
    await enter(fixture, time, '1730')
    expect(host.value()).toBe('2026-12-09T17:30')
    // After the last day: not taken.
    await enter(fixture, day, '25/12/2026')
    expect(host.value()).toBe('2026-12-09T17:30')
  })

  it('gives the form a value it cannot read for a text that is no time', async () => {
    const { host, fixture, time } = await render(Host)
    await enter(fixture, time, '25:99')
    expect(host.value()).toBe('2026-12-10T25:99')
    await enter(fixture, time, '')
    expect(host.value()).toBe('2026-12-10T')
  })

  it('empties the time with the day, where it may be empty', async () => {
    const { host, fixture, day, time } = await render(Host)
    host.clearable.set(true)
    await fixture.whenStable()
    await enter(fixture, day, '')
    expect(host.value()).toBe('')
    expect([day.value, time.value]).toEqual(['', ''])
    // Filled in again, in any order.
    await enter(fixture, time, '9:00')
    expect(host.value()).toBe('T09:00')
    await enter(fixture, day, '11/12/2026')
    expect(host.value()).toBe('2026-12-11T09:00')
  })

  it('does not submit its form on Enter', async () => {
    const { day, time } = await render(Host)
    for (const field of [day, time]) {
      const press = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      field.dispatchEvent(press)
      expect(press.defaultPrevented).toBe(true)
    }
  })

  it('tells assistive technology about a mistake in both fields', async () => {
    const { host, fixture, day, time } = await render(Host)
    const described = () => [day, time].map((field) => [field.getAttribute('aria-invalid'), field.getAttribute('aria-describedby')])
    expect(described()).toEqual([
      ['false', null],
      ['false', null],
    ])
    host.invalid.set(true)
    await fixture.whenStable()
    expect(described()).toEqual([
      ['true', 'why'],
      ['true', 'why'],
    ])
  })

  it('binds to a Signal Forms field', async () => {
    const { host, fixture, day, time } = await render(InSignalForm)
    expect([day.value, time.value]).toEqual(['10/12/2026', '08:05'])
    await enter(fixture, time, '9:30')
    expect(host.values().at).toBe('2026-12-10T09:30')
  })
})
