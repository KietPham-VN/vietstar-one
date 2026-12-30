import { Component, signal } from '@angular/core'
import { type ComponentFixture, TestBed } from '@angular/core/testing'
import { describe, expect, it } from 'vitest'
import { provideZorro } from '../../core/ui-config/zorro'
import { TimePicker } from './time-picker'

@Component({
  imports: [TimePicker],
  template: `
    <label for="opens">Giờ mở cửa</label>
    <vs-time-picker
      controlId="opens"
      [time]="time()"
      [invalid]="invalid()"
      [describedBy]="invalid() ? 'why' : null"
      (timeChange)="changes.push($event); time.set($event)"
    />
    <vs-time-picker controlId="closes" time="17:00" />
  `,
})
class Host {
  readonly time = signal('07:00')
  readonly invalid = signal(false)
  readonly changes: string[] = []
}

async function render(): Promise<{ fixture: ComponentFixture<Host>; host: Host; field: HTMLInputElement }> {
  TestBed.configureTestingModule({ providers: [provideZorro()] })
  const fixture = TestBed.createComponent(Host)
  document.body.append(fixture.nativeElement as HTMLElement)
  await fixture.whenStable()
  const field = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('#opens')
  if (!field) throw new Error('no field')
  return { fixture, host: fixture.componentInstance, field }
}

async function typeText(fixture: ComponentFixture<Host>, field: HTMLInputElement, value: string): Promise<void> {
  field.focus()
  field.value = value
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await fixture.whenStable()
}

async function leave(fixture: ComponentFixture<Host>, field: HTMLInputElement): Promise<void> {
  field.blur()
  await fixture.whenStable()
}

describe('TimePicker', () => {
  it('shows the time and takes a typed one when the field is left', async () => {
    const { fixture, host, field } = await render()
    expect(field.value).toBe('07:00')
    await typeText(fixture, field, '8:15')
    await leave(fixture, field)
    expect(host.time()).toBe('08:15')
    expect(field.value).toBe('08:15')
  })

  it('takes a typed time on Enter, once', async () => {
    const { fixture, host, field } = await render()
    await typeText(fixture, field, '22:00')
    // Enter in a form's text field also submits the form, unless the key press is taken.
    const press = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    field.dispatchEvent(press)
    expect(press.defaultPrevented).toBe(true)
    field.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }))
    await fixture.whenStable()
    await leave(fixture, field)
    expect(host.changes).toEqual(['22:00'])
  })

  it('gives a text that is no time to the form', async () => {
    const { fixture, host, field } = await render()
    await typeText(fixture, field, '25:99')
    await leave(fixture, field)
    expect(host.changes.at(-1)).toBe('25:99')
  })

  it('gives an emptied field to the form', async () => {
    const { fixture, host, field } = await render()
    await typeText(fixture, field, '')
    await leave(fixture, field)
    expect(host.time()).toBe('')
  })

  it('reports nothing when the field is left as it was', async () => {
    const { fixture, host, field } = await render()
    field.focus()
    await leave(fixture, field)
    expect(host.changes).toEqual([])
  })

  it('opens columns that the keyboard can reach and scroll, each with a name', async () => {
    const { fixture, field } = await render()
    field.click()
    await fixture.whenStable()
    const columns = [...document.querySelectorAll('.vs-time-panel .ant-picker-time-panel-column')]
    expect(columns.map((column) => [column.getAttribute('tabindex'), column.getAttribute('aria-label')])).toEqual([
      ['0', 'Giờ'],
      ['0', 'Phút'],
    ])
  })

  it('names the columns of each panel, also when another one is just closing', async () => {
    const { fixture, field } = await render()
    field.click()
    await fixture.whenStable()
    // A browser still shows the closing panel when the next one opens; here a copy stays in its place.
    const closing = document.querySelector('.vs-time-panel')?.cloneNode(true) as HTMLElement
    document.body.prepend(closing)
    document.getElementById('closes')?.click()
    await fixture.whenStable()
    const panel = [...document.querySelectorAll('.vs-time-panel')].at(-1)
    const names = [...(panel?.querySelectorAll('.ant-picker-time-panel-column') ?? [])].map((column) => column.getAttribute('aria-label'))
    closing.remove()
    expect(panel).not.toBe(closing)
    expect(names).toEqual(['Giờ', 'Phút'])
  })

  it('tells assistive technology about a mistake', async () => {
    const { fixture, host, field } = await render()
    expect(field.getAttribute('aria-invalid')).toBe('false')
    expect(field.hasAttribute('aria-describedby')).toBe(false)
    host.invalid.set(true)
    await fixture.whenStable()
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(field.getAttribute('aria-describedby')).toBe('why')
  })
})
