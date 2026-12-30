import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { describe, expect, it } from 'vitest'
import { BesideFields } from './beside-fields'

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BesideFields],
  template: `<vs-beside-fields><button type="button">Thêm</button></vs-beside-fields>`,
})
class Host {}

describe('vs-beside-fields', () => {
  it('puts what stands beside a field below an empty line that nobody hears', async () => {
    TestBed.configureTestingModule({ imports: [Host], providers: [provideZonelessChangeDetection()] })
    const fixture = TestBed.createComponent(Host)
    await fixture.whenStable()
    const root = fixture.nativeElement as HTMLElement
    const [label, control, ...rest] = root.querySelector('vs-beside-fields')?.children ?? []
    expect(label?.textContent.trim()).toBe('')
    expect(label?.getAttribute('aria-hidden')).toBe('true')
    expect(control?.textContent).toBe('Thêm')
    expect(rest).toEqual([])
  })
})
