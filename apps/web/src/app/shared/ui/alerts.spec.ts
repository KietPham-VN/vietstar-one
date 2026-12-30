import { provideZonelessChangeDetection, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { describe, expect, it, vi } from 'vitest'
import { ChangedElsewhereAlert } from './alerts'

describe('vs-changed-elsewhere-alert', () => {
  it('takes no place until the record changed elsewhere, then warns and offers to discard the edits', async () => {
    TestBed.configureTestingModule({ imports: [ChangedElsewhereAlert], providers: [provideZonelessChangeDetection()] })
    const baseline = { changedElsewhere: signal(false), discard: vi.fn() }
    const fixture = TestBed.createComponent(ChangedElsewhereAlert)
    fixture.componentRef.setInput('baseline', baseline)
    await fixture.whenStable()
    const host = fixture.nativeElement as HTMLElement
    // `empty:hidden`: a block without content would still get the space between the parts of a form.
    expect(host.classList).toContain('empty:hidden')
    expect(host.matches(':empty')).toBe(true)

    baseline.changedElsewhere.set(true)
    await fixture.whenStable()
    expect(host.matches(':empty')).toBe(false)
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Đã được người khác thay đổi')
    host.querySelector('button')?.click()
    expect(baseline.discard).toHaveBeenCalledOnce()
  })
})
