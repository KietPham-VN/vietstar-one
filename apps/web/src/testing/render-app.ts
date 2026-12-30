// The real application (routes, query cache, interceptors, session handling)
// over an in-memory backend, for component tests that go through routing.
// Ported from 213da57:apps/web/src/test/render-app.tsx.
import type { MessageInitShape } from '@bufbuild/protobuf'
import { inject, provideZonelessChangeDetection } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { provideRouter, Router, type Route, type Routes, withComponentInputBinding, withRouterConfig } from '@angular/router'
import { RouterTestingHarness } from '@angular/router/testing'
import { type ConnectRouter, createRouterTransport } from '@connectrpc/connect'
import { ScopeKind, UserStatus } from '@vietstar/api-client/identity'
import type { GetCurrentUserResponseSchema, SessionLifetimeSchema } from '@vietstar/api-client/identity/auth'
import { vi } from 'vitest'
import { routes } from '../app/app.routes'
import { API_TRANSPORT, SESSION_HOOKS } from '../app/core/api/api-transport'
import { CsrfToken } from '../app/core/api/csrf'
import { createAppInterceptors } from '../app/core/api/transport'
import { BrowserNavigation } from '../app/core/session/auth-flow'
import { provideSessionHooks } from '../app/core/session/session-expiry'

/** Time to load every lazy route's code once per test file (cold module graph under parallel files). */
export const PRELOAD_TIMEOUT_MS = 60_000

async function preload(list: Routes): Promise<void> {
  await Promise.all(
    list.map(async (route: Route) => {
      await route.loadComponent?.()
      const children = await route.loadChildren?.()
      const nested = Array.isArray(children) ? children : []
      await preload([...(route.children ?? []), ...nested])
    }),
  )
}

/**
 * Loads the code of every lazy route, so the first test of a file does not
 * spend its time budget on module loading. Call from `beforeAll` with
 * `PRELOAD_TIMEOUT_MS`.
 */
export function preloadApp(): Promise<void> {
  return preload(routes)
}

export interface RenderedApp {
  harness: RouterTestingHarness
  root: HTMLElement
  /** Full-page navigations (sign-in, sign-out form posts) the application asked for. */
  assigned: string[]
  submitted: HTMLFormElement[]
  /** Settles change detection and pending tasks. */
  stable: () => Promise<void>
}

/** Renders `url` in the real application, with `backend` serving every RPC. */
export async function renderApp(url: string, backend: (router: ConnectRouter) => void): Promise<RenderedApp> {
  const assigned: string[] = []
  const submitted: HTMLFormElement[] = []
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      provideRouter(
        routes,
        withComponentInputBinding(),
        withRouterConfig({ paramsInheritanceStrategy: 'always', canceledNavigationResolution: 'computed' }),
      ),
      provideSessionHooks(),
      {
        provide: API_TRANSPORT,
        useFactory: () =>
          createRouterTransport(backend, { transport: { interceptors: createAppInterceptors(inject(CsrfToken), inject(SESSION_HOOKS)) } }),
      },
      {
        provide: BrowserNavigation,
        useValue: {
          assign: (target: string) => assigned.push(target),
          submit: (form: HTMLFormElement) => submitted.push(form),
        },
      },
    ],
  })
  const harness = await RouterTestingHarness.create(url)
  const root = harness.fixture.nativeElement as HTMLElement
  const stable = async () => {
    await harness.fixture.whenStable()
  }
  await stable()
  return { harness, root, assigned, submitted, stable }
}

export function currentUser(
  permissionCodes: string[],
  scopeKind: ScopeKind = ScopeKind.GLOBAL,
  session?: MessageInitShape<typeof SessionLifetimeSchema>,
): MessageInitShape<typeof GetCurrentUserResponseSchema> {
  return {
    user: { id: 'u-1', username: 'admin', email: 'admin@example.test', displayName: 'Admin', status: UserStatus.ACTIVE, version: 1n },
    permissions: permissionCodes.map((code) => ({ code, scope: { kind: scopeKind } })),
    csrfToken: 'csrf-from-me',
    session,
  }
}

const normalize = (text: string | null) => (text ?? '').replace(/\s+/g, ' ').trim()

/** Elements under `root` matching `selector` whose text (or aria-label) is `name`. */
export function allByText(root: ParentNode, selector: string, name: string | RegExp): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(selector)].filter((element) => {
    const text = normalize(element.getAttribute('aria-label') ?? element.textContent)
    return typeof name === 'string' ? text === name : name.test(text)
  })
}

/** The only element of `found`; throws with `what` otherwise. */
function single<T>(found: T[], what: string): T {
  const [first, ...rest] = found
  if (first === undefined || rest.length > 0) throw new Error(`expected one ${what}, found ${String(found.length)}`)
  return first
}

/** The single element matching `selector` named `name`; throws otherwise. */
export function byText(root: ParentNode, selector: string, name: string | RegExp): HTMLElement {
  return single(allByText(root, selector, name), `${selector} named ${String(name)}`)
}

/** Waits (settling the app between tries) until `query` returns an element. */
export async function findBy<T>(app: RenderedApp, query: () => T): Promise<T> {
  return vi.waitFor(
    async () => {
      await app.stable()
      return query()
    },
    { timeout: 3_000, interval: 20 },
  )
}

/** Clicks `element` and settles the application. */
export async function click(app: RenderedApp, element: HTMLElement): Promise<void> {
  element.click()
  await app.stable()
}

/** Types `value` into an input and settles the application. */
export async function type(app: RenderedApp, input: HTMLElement, value: string): Promise<void> {
  if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) throw new Error('not a text field')
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await app.stable()
}

/** Types a day (`dd/mm/yyyy`, or nothing to clear it) into a day picker's field and confirms it with Enter. */
export async function typeDay(app: RenderedApp, input: HTMLElement, value: string): Promise<void> {
  input.focus()
  // The first keystroke opens the calendar; Enter takes the typed day.
  await type(app, input, value)
  input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }))
  await app.stable()
}

/** The text of every element under `root` matching `selector`. */
export function texts(root: ParentNode, selector: string): string[] {
  return [...root.querySelectorAll(selector)].map((element) => normalize(element.textContent))
}

/** Whether some element under `root` contains exactly `text`. */
export function hasText(root: ParentNode, text: string): boolean {
  return normalize(root.textContent).includes(text)
}

/** The form control labelled `label` (a `<label for>` or an `aria-label`). */
export function fieldByLabel(root: ParentNode, label: string | RegExp): HTMLElement {
  const matches = (text: string | null) => (typeof label === 'string' ? normalize(text) === label : label.test(normalize(text)))
  const labelled = [...root.querySelectorAll('label[for]')].filter((element) => matches(element.textContent))
  const controls = labelled
    .map((element) => document.getElementById(element.getAttribute('for') ?? ''))
    .filter((element): element is HTMLElement => element !== null)
  const named = [...root.querySelectorAll<HTMLElement>('[aria-label]')].filter(
    (element) => element.matches('input, textarea, select') && matches(element.getAttribute('aria-label')),
  )
  return single([...controls, ...named], `field labelled ${String(label)}`)
}

/** The table whose caption is `caption`. */
export function tableByCaption(root: ParentNode, caption: string): HTMLTableElement {
  const found = [...root.querySelectorAll('table')].filter((table) => normalize(table.caption?.textContent ?? '') === caption)
  return single(found, `table "${caption}"`)
}

/** The open alert dialog (rendered in the CDK overlay, outside the application root). */
export function alertDialog(): HTMLElement {
  const found = document.querySelector<HTMLElement>('[role="alertdialog"]')
  if (!found) throw new Error('no alert dialog is open')
  return found
}

/** The checkbox input of the NG-ZORRO `label[nz-checkbox]` whose text is `name`. */
export function checkboxNamed(root: ParentNode, name: string | RegExp): HTMLInputElement {
  const label = byText(root, 'label[nz-checkbox]', name)
  const input = label.querySelector<HTMLInputElement>('input[type="checkbox"]')
  if (!input) throw new Error(`checkbox ${String(name)} has no input`)
  return input
}

/** How long a test waits, without settling the application, for a change made while an answer is held. */
export const HELD_WAIT = { timeout: 3_000, interval: 20 }

/** Opens `url` in a rendered application while its answers are held, which never settles, and waits until `check` passes. */
export async function openHeld(app: RenderedApp, url: string, check: () => void): Promise<void> {
  void TestBed.inject(Router).navigateByUrl(url)
  await whileHeld(app, check)
}

/** Waits for a change made while an answer is held. */
export function whileHeld(app: RenderedApp, check: () => void): Promise<void> {
  return vi.waitFor(() => {
    app.harness.fixture.detectChanges()
    check()
  }, HELD_WAIT)
}

/** The page is on screen with its placeholders. */
export const waiting = (app: RenderedApp) => () => {
  if (!app.root.querySelector('vs-loading-frame')) throw new Error('no placeholders')
}

/** A promise a fake backend awaits to hold its answer, and the function that lets it through. */
export function gate(): { promise: Promise<void>; open: () => void } {
  const held: { release?: () => void } = {}
  const promise = new Promise<void>((resolve) => {
    held.release = resolve
  })
  return { promise, open: () => held.release?.() }
}
