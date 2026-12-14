import { Component } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { describe, expect, it } from 'vitest'
import { SkipLink } from './skip-link'

@Component({
  imports: [SkipLink],
  template: `<a href="#main" vsSkipLink>Chuyển đến nội dung chính</a>
    <main id="main">Nội dung</main>`,
})
class Host {}

describe('vsSkipLink', () => {
  it('focuses the target on the same page instead of following /#main', async () => {
    const fixture = TestBed.createComponent(Host)
    await fixture.whenStable()
    const root = fixture.nativeElement as HTMLElement
    document.body.appendChild(root)
    try {
      const link = root.querySelector('a')
      if (!link) throw new Error('the skip link did not render')
      const click = new MouseEvent('click', { bubbles: true, cancelable: true })
      link.dispatchEvent(click)
      expect(click.defaultPrevented).toBe(true)
      expect(document.activeElement).toBe(root.querySelector('#main'))
      expect(root.querySelector('#main')?.getAttribute('tabindex')).toBe('-1')
    } finally {
      root.remove()
    }
  })
})
