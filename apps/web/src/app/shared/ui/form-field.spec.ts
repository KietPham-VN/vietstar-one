import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { describe, expect, it } from 'vitest'
import { BesideFields, FormFieldFrame } from './form-field'

// Ported from 213da57:apps/web/src/components/form-field.tsx's contract: the label is
// the exact accessible name, the asterisk is outside it and hidden, and the
// control says it is required.

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BesideFields, FormFieldFrame],
  template: `
    <vs-form-field label="Tên đăng nhập" for="username" [required]="required()">
      <input id="username" />
    </vs-form-field>
    <vs-beside-fields><button type="button">Thêm</button></vs-beside-fields>
  `,
})
class Host {
  readonly required = signal(true)
}

async function render() {
  TestBed.configureTestingModule({ imports: [Host], providers: [provideZonelessChangeDetection()] })
  const fixture = TestBed.createComponent(Host)
  await fixture.whenStable()
  return fixture
}

describe('vs-form-field', () => {
  it('keeps the label exact and marks the control required', async () => {
    const fixture = await render()
    const root = fixture.nativeElement as HTMLElement
    const label = root.querySelector('label')
    expect(label?.textContent.trim()).toBe('Tên đăng nhập')
    expect(label?.htmlFor).toBe('username')
    expect(root.querySelector('[aria-hidden="true"]')?.textContent).toBe('*')
    expect(root.querySelector('#username')?.getAttribute('aria-required')).toBe('true')
  })

  it('drops the marks when the field is optional', async () => {
    const fixture = await render()
    fixture.componentInstance.required.set(false)
    await fixture.whenStable()
    const root = fixture.nativeElement as HTMLElement
    expect(root.querySelector('vs-form-field [aria-hidden="true"]')).toBeNull()
    expect(root.querySelector('#username')?.hasAttribute('aria-required')).toBe(false)
  })

  it('puts what stands beside a field below an empty line that nobody hears', async () => {
    const root = (await render()).nativeElement as HTMLElement
    const [label, control, ...rest] = root.querySelector('vs-beside-fields')?.children ?? []
    expect(label?.textContent.trim()).toBe('')
    expect(label?.getAttribute('aria-hidden')).toBe('true')
    expect(control?.textContent).toBe('Thêm')
    expect(rest).toEqual([])
  })
})
