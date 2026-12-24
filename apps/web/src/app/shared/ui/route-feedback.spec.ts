import { Location } from '@angular/common'
import { ChangeDetectionStrategy, Component, effect, inject, provideZonelessChangeDetection, type Type } from '@angular/core'
import { type ComponentFixture, TestBed } from '@angular/core/testing'
import {
  type CanActivateFn,
  provideRouter,
  Router,
  RouterLink,
  RouterLinkActive,
  RouterOutlet,
  withInMemoryScrolling,
  withNavigationErrorHandler,
} from '@angular/router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { gate, HELD_WAIT } from '../../../testing/render-app'
import { RouteProgress } from '../../core/routing/route-progress'
import { DocumentMeta } from '../../core/seo/document-meta'
import { provideDocumentTitles } from '../../core/seo/page-title'
import { PendingLink, RouteFeedback, RouteReveal } from './route-feedback'

@Component({
  selector: 'vs-test-start',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<a routerLink="/slow" id="inside">Mở</a>',
  imports: [RouterLink],
})
class StartPage {}

@Component({ selector: 'vs-test-page', changeDetection: ChangeDetectionStrategy.OnPush, template: '<h1>Trang</h1>' })
class OtherPage {}

/** A website page: it writes its own title, after its data. */
@Component({ selector: 'vs-test-site', changeDetection: ChangeDetectionStrategy.OnPush, template: '<h1>Trang web</h1>' })
class SitePage {
  constructor() {
    const meta = inject(DocumentMeta)
    effect(() => {
      meta.noindex('Sản phẩm | Vietstar')
    })
  }
}

@Component({
  selector: 'vs-test-frame',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet, RouterLink, RouterLinkActive, RouteFeedback, RouteReveal, PendingLink],
  template: `
    <nav>
      @for (path of ['/start', '/slow', '/other', '/failing', '/site']; track path) {
        <a [routerLink]="path" vsPendingLink routerLinkActive ariaCurrentWhenActive="page">{{ path }}</a>
      }
    </nav>
    <main id="main" tabindex="-1"><router-outlet vsRouteReveal /></main>
    <vs-route-feedback />
  `,
})
class Frame {}

/** A lazy page whose code arrives when the test says so. */
function lazyPage() {
  const code: { load?: (page: Type<unknown>) => void; fail?: (error: Error) => void } = {}
  const component = new Promise<Type<unknown>>((resolve, reject) => {
    code.load = resolve
    code.fail = reject
  })
  return { component, load: () => code.load?.(OtherPage), fail: () => code.fail?.(new Error('chunk failed')) }
}

describe('route feedback', () => {
  let fixture: ComponentFixture<Frame>
  let root: HTMLElement
  let router: Router
  let slow: ReturnType<typeof lazyPage>
  let failing: ReturnType<typeof lazyPage>
  let decision: ReturnType<typeof gate>
  const failures = vi.fn()

  const link = (path: string) => {
    const found = root.querySelector<HTMLAnchorElement>(`nav a[href="${path}"]`)
    if (!found) throw new Error(`no link to ${path}`)
    return found
  }
  const line = () => root.querySelector('[data-testid="route-pending"]')
  const marked = () => [...root.querySelectorAll('nav a[data-pending]')].map((element) => element.getAttribute('href'))
  const current = () => [...root.querySelectorAll('nav a[aria-current="page"]')].map((element) => element.getAttribute('href'))
  const announced = () => root.querySelector('[data-testid="route-announcement"]')?.textContent
  const revealed = () => root.querySelector('.vs-route-reveal')
  const pendingPath = () => TestBed.inject(RouteProgress).pendingPath()

  async function showsPending(path: string) {
    await vi.waitFor(() => {
      expect(marked()).toEqual([path])
      expect(line()).not.toBeNull()
    }, HELD_WAIT)
  }
  async function atRest(url: string) {
    await vi.waitFor(() => {
      expect(router.url).toBe(url)
      expect(pendingPath()).toBeUndefined()
      expect(line()).toBeNull()
      expect(marked()).toEqual([])
    }, HELD_WAIT)
    await fixture.whenStable()
  }

  beforeEach(async () => {
    slow = lazyPage()
    failing = lazyPage()
    decision = gate()
    failures.mockClear()
    const redirected: CanActivateFn = async () => {
      const target = inject(Router).parseUrl('/other')
      await decision.promise
      return target
    }
    const refused: CanActivateFn = async () => {
      await decision.promise
      return false
    }
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideDocumentTitles(),
        provideRouter(
          [
            { path: 'start', title: 'Bắt đầu', component: StartPage },
            { path: 'slow', title: 'Tồn kho', loadComponent: () => slow.component },
            { path: 'other', title: 'Khác', component: OtherPage },
            { path: 'failing', title: 'Hỏng', loadComponent: () => failing.component },
            { path: 'site', data: { seo: true }, component: SitePage },
            { path: 'redirected', component: OtherPage, canActivate: [redirected] },
            { path: 'refused', component: OtherPage, canActivate: [refused] },
          ],
          withInMemoryScrolling(),
          withNavigationErrorHandler(failures),
        ),
      ],
    })
    fixture = TestBed.createComponent(Frame)
    root = fixture.nativeElement as HTMLElement
    document.body.append(root)
    router = TestBed.inject(Router)
    TestBed.inject(Location).go('/start')
    router.initialNavigation()
    await atRest('/start')
  })

  afterEach(() => {
    root.remove()
  })

  it('shows nothing for the first page', () => {
    expect(announced()).toBe('')
    expect(revealed()).toBeNull()
    expect(document.activeElement).toBe(document.body)
    expect(document.title).toBe('Bắt đầu | Vietstar One')
  })

  it('marks the destination at once and keeps the current page current until it opens', async () => {
    link('/slow').focus()
    link('/slow').click()
    expect(pendingPath(), 'pending within the click itself').toBe('/slow')
    await showsPending('/slow')
    expect(current()).toEqual(['/start'])
    expect(announced()).toBe('Đang mở trang…')
    expect(document.title).toBe('Bắt đầu | Vietstar One')

    slow.load()
    await atRest('/slow')
    expect(current()).toEqual(['/slow'])
    expect(announced()).toBe('Tồn kho | Vietstar One')
    expect(revealed()?.tagName).toBe('VS-TEST-PAGE')
    expect(document.activeElement, 'the frame’s link keeps the focus').toBe(link('/slow'))
  })

  it('moves focus to the main region when the link left with its page', async () => {
    root.querySelector<HTMLElement>('#inside')?.focus()
    root.querySelector<HTMLElement>('#inside')?.click()
    slow.load()
    await atRest('/slow')
    expect(document.activeElement?.id).toBe('main')
  })

  it('follows only the last of several quick navigations', async () => {
    link('/slow').click()
    await showsPending('/slow')
    link('/failing').click()
    await showsPending('/failing')
    link('/other').click()
    await atRest('/other')
    // The code of the abandoned pages arrives late, or not at all.
    slow.load()
    failing.fail()
    await atRest('/other')
    expect(document.title).toBe('Khác | Vietstar One')
    expect(announced()).toBe('Khác | Vietstar One')
    expect(failures).not.toHaveBeenCalled()
  })

  it('ends when the user chooses the page already shown', async () => {
    link('/slow').click()
    await showsPending('/slow')
    link('/start').click()
    await atRest('/start')
    slow.load()
    await atRest('/start')
    expect(current()).toEqual(['/start'])
  })

  it('ends when Back replaces the navigation', async () => {
    link('/other').click()
    await atRest('/other')
    link('/slow').click()
    await showsPending('/slow')
    TestBed.inject(Location).back()
    await atRest('/start')
    slow.load()
    await atRest('/start')
    expect(document.title).toBe('Bắt đầu | Vietstar One')
  })

  it('follows a guard’s redirect to its page', async () => {
    void router.navigateByUrl('/redirected')
    await vi.waitFor(() => {
      expect(line()).not.toBeNull()
    }, HELD_WAIT)
    decision.open()
    await atRest('/other')
    expect(announced()).toBe('Khác | Vietstar One')
  })

  it('ends when a guard refuses the page', async () => {
    const opened = router.navigateByUrl('/refused')
    await vi.waitFor(() => {
      expect(line()).not.toBeNull()
    }, HELD_WAIT)
    decision.open()
    expect(await opened).toBe(false)
    await atRest('/start')
    expect(announced()).toBe('')
  })

  it('ends when the code of the page fails to load', async () => {
    const opened = router.navigateByUrl('/failing')
    await showsPending('/failing')
    failing.fail()
    await expect(opened).rejects.toThrow('chunk failed')
    await atRest('/start')
    expect(failures).toHaveBeenCalledOnce()
    expect(document.title).toBe('Bắt đầu | Vietstar One')
  })

  it('ends when the navigation is aborted', async () => {
    void router.navigateByUrl('/slow')
    await showsPending('/slow')
    router.currentNavigation()?.abort()
    await atRest('/start')
  })

  it('stays quiet for a change of the query or the fragment', async () => {
    const seen: unknown[] = []
    const events = router.events.subscribe(() => seen.push(pendingPath()))
    await router.navigateByUrl('/start?q=a')
    await router.navigateByUrl('/start?q=a#ket-qua')
    events.unsubscribe()
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every((path) => path === undefined)).toBe(true)
    await atRest('/start?q=a#ket-qua')
    expect(announced()).toBe('')
    expect(revealed()).toBeNull()
  })

  it('announces a website page once the page has written its title', async () => {
    link('/site').click()
    await atRest('/site')
    expect(announced()).toBe('Sản phẩm | Vietstar')
  })
})
