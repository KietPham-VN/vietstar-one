import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { describe, expect, it } from 'vitest'
import { LoadingState, TableSkeleton } from './states'

/*
 * The end-to-end checks wait for loading markup to disappear before axe and
 * screenshots run (`LOADING` in e2e/a11y.ts). After the migration that wait
 * looked for React classes and matched nothing, so it passed at once (audit
 * finding WEB-03). These tests keep the selector and the markup together:
 * change one, and this fails until the other follows.
 */
const LOADING = '.vs-skeleton, vs-loading-state'

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LoadingState, TableSkeleton],
  template: `<vs-loading-state /><vs-table-skeleton [columns]="2" />`,
})
class Loading {}

describe('loading states', () => {
  it('render markup the end-to-end settle() waits for', async () => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] })
    const fixture = TestBed.createComponent(Loading)
    await fixture.whenStable()
    const root = fixture.nativeElement as HTMLElement

    expect(root.querySelectorAll('vs-loading-state')).toHaveLength(1)
    expect(root.querySelectorAll('vs-table-skeleton .vs-skeleton').length).toBeGreaterThan(0)
    for (const element of [root.querySelector('vs-loading-state'), root.querySelector('vs-table-skeleton')]) {
      expect(element?.getAttribute('role')).toBe('status')
      expect(element?.matches(LOADING) || element?.querySelector(LOADING) !== null).toBe(true)
    }
  })
})
