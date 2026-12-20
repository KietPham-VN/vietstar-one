import { AuthService } from '@vietstar/api-client/identity/auth'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { SystemService } from '@vietstar/api-client/system'
import { TestBed } from '@angular/core/testing'
import { Router } from '@angular/router'
import { Code, ConnectError } from '@connectrpc/connect'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  allByText,
  byText,
  currentUser,
  findBy,
  hasText,
  PRELOAD_TIMEOUT_MS,
  preloadApp,
  type RenderedApp,
  renderApp,
} from '../../../testing/render-app'
import { SIGN_IN_LOCK } from '../../core/session/auth-flow'
import { pendingSignIn } from '../../core/session/pending-sign-in'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const SIGN_IN = '/api/auth/login?returnUrl=%2Fdashboard'

/** A backend for the public website and AuthService; counts GetCurrentUser calls. */
function backend(signedIn: boolean) {
  const calls = { getCurrentUser: 0 }
  const serve = (router: Parameters<Parameters<typeof renderApp>[1]>[0]) => {
    router.service(PublicCatalogService, { getSiteContact: () => ({}) })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    router.service(AuthService, {
      getCurrentUser: () => {
        calls.getCurrentUser++
        if (!signedIn) throw new ConnectError('signed out', Code.Unauthenticated)
        return currentUser([])
      },
    })
  }
  return { calls, serve }
}

/** The header's sign-in link (the bar's; the phone panel has a second one). */
const signInLink = (app: RenderedApp) => {
  const [link] = allByText(app.root, 'a.site-sign-in', 'Đăng nhập')
  if (!link) throw new Error('no sign-in link')
  return link
}

/** Clicks like a user (primary button, optional modifiers); returns whether the page handled the click itself. */
async function press(app: RenderedApp, link: HTMLElement, init: MouseEventInit = {}): Promise<boolean> {
  let handled = false
  // Runs after the page's own listener; it then stops what was left to the browser (jsdom implements no navigation).
  document.addEventListener(
    'click',
    (event) => {
      handled = event.defaultPrevented
      event.preventDefault()
    },
    { once: true },
  )
  link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }))
  await app.stable()
  return handled
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

/** Replaces the Web Locks API, which jsdom lacks, by one lock another tab holds until `release`. */
function lockHeldByAnotherTab() {
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  const names: string[] = []
  let tail: Promise<unknown> = held
  const locks = {
    request(name: string, callback: () => Promise<void>) {
      names.push(name)
      const run = tail.then(() => callback())
      tail = run.catch(() => undefined)
      return run
    },
  }
  Object.defineProperty(navigator, 'locks', { value: locks, configurable: true })
  return {
    names,
    release: () => {
      release()
    },
  }
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'locks')
})

describe('website sign-in link', () => {
  it('links to Keycloak itself, so it works before hydration and in a new tab', async () => {
    const { serve } = backend(false)
    const app = await renderApp('/contact', serve)
    const links = await findBy(app, () => allByText(app.root, 'a', 'Đăng nhập'))
    expect(links).toHaveLength(2)
    for (const link of links) expect(link.getAttribute('href')).toBe(SIGN_IN)
  })

  it('leaves for Keycloak at once without a session check or the /login page, and remembers the target', async () => {
    const { calls, serve } = backend(false)
    const app = await renderApp('/contact', serve)
    const link = await findBy(app, () => signInLink(app))
    expect(await press(app, link)).toBe(true)
    await findBy(app, () => {
      expect(app.assigned).toEqual([SIGN_IN])
    })
    expect(calls.getCurrentUser).toBe(0)
    expect(TestBed.inject(Router).url).toBe('/contact')
    expect(hasText(app.root, 'Đang chuyển đến trang đăng nhập…')).toBe(false)
    expect(pendingSignIn(sessionStorage, Date.now())?.target).toBe('/dashboard')
  })

  it('shows the link busy from the click until the page is restored from the back-forward cache', async () => {
    const { serve } = backend(false)
    const app = await renderApp('/contact', serve)
    const link = await findBy(app, () => signInLink(app))
    expect(link.hasAttribute('aria-busy')).toBe(false)
    expect(link.querySelector('.vs-spinner')).toBeNull()

    await press(app, link)
    expect(link.getAttribute('aria-busy')).toBe('true')
    expect(link.querySelector('.vs-spinner')?.getAttribute('aria-hidden')).toBe('true')
    expect(signInLink(app)).toBe(link)

    window.dispatchEvent(new Event('pageshow'))
    await app.stable()
    expect(link.hasAttribute('aria-busy')).toBe(false)
    expect(link.querySelector('.vs-spinner')).toBeNull()
  })

  it('starts one sign-in however often it is clicked, and again after the page is restored from the back-forward cache', async () => {
    const { serve } = backend(false)
    const app = await renderApp('/contact', serve)
    const link = await findBy(app, () => signInLink(app))
    await press(app, link)
    await press(app, link)
    await press(app, link)
    await settle()
    expect(app.assigned).toEqual([SIGN_IN])

    window.dispatchEvent(new Event('pageshow'))
    await press(app, link)
    await findBy(app, () => {
      expect(app.assigned).toEqual([SIGN_IN, SIGN_IN])
    })
  })

  it('leaves new-tab and new-window clicks to the browser', async () => {
    const { serve } = backend(false)
    const app = await renderApp('/contact', serve)
    const link = await findBy(app, () => signInLink(app))
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
      expect(await press(app, link, modifier), JSON.stringify(modifier)).toBe(false)
    }
    await settle()
    expect(app.assigned).toEqual([])
  })

  it('also signs in straight from the phone menu, closing it', async () => {
    const { calls, serve } = backend(false)
    const app = await renderApp('/contact', serve)
    await press(app, await findBy(app, () => byText(app.root, 'button', 'Menu điều hướng')))
    const [, panelLink] = allByText(app.root, 'a', 'Đăng nhập')
    if (!panelLink) throw new Error('no panel sign-in link')
    expect(await press(app, panelLink)).toBe(true)
    await findBy(app, () => {
      expect(app.assigned).toEqual([SIGN_IN])
    })
    expect(calls.getCurrentUser).toBe(0)
    expect(TestBed.inject(Router).url).toBe('/contact')
    const menuButton = byText(app.root, 'button', 'Menu điều hướng')
    expect(menuButton.getAttribute('aria-expanded')).toBe('false')
    // The panel is closed, so the menu button carries the pending state on phones.
    expect(panelLink.getAttribute('aria-busy')).toBe('true')
    expect(menuButton.querySelector('.vs-spinner')?.getAttribute('aria-hidden')).toBe('true')
  })

  it('goes straight to the staff area when this tab already holds the signed-in user', async () => {
    const { calls, serve } = backend(true)
    const app = await renderApp('/profile', serve)
    await findBy(app, () => {
      expect(calls.getCurrentUser).toBe(1)
    })
    const router = TestBed.inject(Router)
    await router.navigateByUrl('/contact')
    const link = await findBy(app, () => signInLink(app))
    expect(await press(app, link)).toBe(true)
    await findBy(app, () => {
      expect(router.url).toBe('/dashboard')
    })
    expect(app.assigned).toEqual([])
    expect(calls.getCurrentUser).toBe(1)
  })

  it('waits for the sign-in lock while another tab is leaving for Keycloak', async () => {
    const other = lockHeldByAnotherTab()
    const { serve } = backend(false)
    const app = await renderApp('/contact', serve)
    const link = await findBy(app, () => signInLink(app))
    await press(app, link)
    await settle()
    expect(other.names).toEqual([SIGN_IN_LOCK])
    expect(app.assigned).toEqual([])

    other.release()
    await findBy(app, () => {
      expect(app.assigned).toEqual([SIGN_IN])
    })
  })
})

describe('the /login page after a website sign-in', () => {
  it('retries a refused callback once for the website target', async () => {
    const { serve } = backend(false)
    const site = await renderApp('/contact', serve)
    await press(site, await findBy(site, () => signInLink(site)))
    await findBy(site, () => {
      expect(site.assigned).toEqual([SIGN_IN])
    })
    TestBed.resetTestingModule()

    const login = await renderApp('/login?error=sign_in_failed', serve)
    await findBy(login, () => {
      expect(login.assigned).toEqual([SIGN_IN])
    })
    expect(pendingSignIn(sessionStorage, Date.now())).toMatchObject({ target: '/dashboard', retried: true })
  })

  it('still handles a staff page whose session expired', async () => {
    const { serve } = backend(false)
    const app = await renderApp('/profile', serve)
    await findBy(app, () => {
      expect(TestBed.inject(Router).url).toBe('/login?redirect=%2Fprofile')
      expect(app.assigned).toEqual(['/api/auth/login?returnUrl=%2Fprofile'])
    })
    expect(hasText(app.root, 'Đang chuyển đến trang đăng nhập…')).toBe(true)
  })
})
