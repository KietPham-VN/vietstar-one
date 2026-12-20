import { Component } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { provideRouter } from '@angular/router'
import { describe, expect, it } from 'vitest'
import { DetailLink } from './detail-link'

@Component({
  imports: [DetailLink],
  template: `<vs-detail-link [link]="['/admin/users', 'u1']" name="Nguyễn An" />`,
})
class Host {}

describe('DetailLink', () => {
  it('is a visible link to the detail page named after the row', async () => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] })
    const fixture = TestBed.createComponent(Host)
    await fixture.whenStable()
    const link = (fixture.nativeElement as HTMLElement).querySelector('a')
    expect(link?.getAttribute('href')).toBe('/admin/users/u1')
    expect(link?.getAttribute('aria-label')).toBe('Xem chi tiết Nguyễn An')
    expect(link?.textContent.trim()).toBe('Chi tiết')
  })
})
