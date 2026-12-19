// A company menu and a signed-in staff member for the menu, branch menu and POS component tests (increment 06.3).
import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { Code, type ConnectRouter, ConnectError } from '@connectrpc/connect'
import { EffectivePermissionSchema, ScopeKind } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { BranchService } from '@vietstar/api-client/operations/branches'
import type { GetMenuResponseSchema } from '@vietstar/api-client/operations/menu'
import { SystemService } from '@vietstar/api-client/system'
import type { PermissionCode } from '../app/core/identity/permissions'
import { currentUser, findBy, type RenderedApp, renderApp } from './render-app'

export type MenuShape = MessageInitShape<typeof GetMenuResponseSchema>

/**
 * Two categories (Trà stopped), two items (Bạc xỉu stopped, its only size unnamed; size L of Cà phê sữa stopped) and
 * two modifier groups (Topping optional up to 2 with Thạch stopped; Đường exactly 1, stopped).
 */
export function menuFixture() {
  return {
    categories: [
      { id: 'c-2', name: 'Trà', position: 2, active: false, version: 1n },
      { id: 'c-1', name: 'Cà phê', position: 1, active: true, version: 3n },
    ],
    items: [
      {
        id: 'i-1',
        categoryId: 'c-1',
        name: 'Cà phê sữa',
        active: true,
        version: 4n,
        modifierGroupIds: ['g-1'],
        variants: [
          { id: 'v-1', name: 'M', priceVnd: 29_000n, active: true },
          { id: 'v-2', name: 'L', priceVnd: 35_000n, active: false },
        ],
      },
      {
        id: 'i-2',
        categoryId: 'c-1',
        name: 'Bạc xỉu',
        active: false,
        version: 1n,
        variants: [{ id: 'v-3', name: '', priceVnd: 30_000n, active: true }],
      },
    ],
    modifierGroups: [
      {
        id: 'g-1',
        name: 'Topping',
        minSelected: 0,
        maxSelected: 2,
        active: true,
        version: 2n,
        modifiers: [
          { id: 'm-1', name: 'Trân châu', priceVnd: 5_000n, active: true },
          { id: 'm-2', name: 'Thạch', priceVnd: 6_000n, active: false },
        ],
      },
      {
        id: 'g-2',
        name: 'Đường',
        minSelected: 1,
        maxSelected: 1,
        active: false,
        version: 1n,
        modifiers: [{ id: 'm-3', name: 'Ít đường', priceVnd: 0n, active: true }],
      },
    ],
  }
}

export const Q1 = { id: 'b-1', code: 'Q1', name: 'Quận 1', address: '1 Lê Lợi', timeZone: 'Asia/Ho_Chi_Minh', active: true, version: 1n }

/** The requests each RPC received, by method name, and handlers that record them. */
export function recorder() {
  const sent: Record<string, unknown[]> = {}
  /** Records the request and answers with `response` (called first when it is a function, which may throw). */
  const answer =
    <T>(name: string, response: T | (() => T)) =>
    (request: unknown): T => {
      const requests = sent[name] ?? []
      requests.push(request)
      sent[name] = requests
      return response instanceof Function ? response() : response
    }
  return { sent, answer }
}

/** A refusal with `code`, as the server sends it. */
export function refused(code: Code = Code.Aborted): () => never {
  return () => {
    throw new ConnectError('refused', code)
  }
}

/** An answer held back until `release`, to look at a screen while its command is in flight. */
export function held<T>(response: T): { answer: () => Promise<T>; release: () => void } {
  let release = (): void => undefined
  const answer = new Promise<T>((resolve) => {
    release = () => {
      resolve(response)
    }
  })
  return {
    answer: () => answer,
    release: () => {
      release()
    },
  }
}

/** The fieldset around `element`: the part of a form a save locks. */
export function fieldsetOf(element: Element): HTMLFieldSetElement {
  const fieldset = element.closest('fieldset')
  if (!fieldset) throw new Error('no fieldset around the element')
  return fieldset
}

/**
 * Renders `url` for a user holding `global` codes at Global, `atBranch` codes at branch Q1 and `elsewhere` codes at
 * another branch, with `backend` mocked.
 */
export function renderStaff(
  url: string,
  grants: { global?: readonly PermissionCode[]; atBranch?: readonly PermissionCode[]; elsewhere?: readonly PermissionCode[] },
  backend: (router: ConnectRouter) => void,
): Promise<RenderedApp> {
  const grant = (code: string, branchId?: string) =>
    create(EffectivePermissionSchema, {
      code,
      scope: branchId ? { kind: ScopeKind.BRANCH, resourceType: 'branch', resourceId: branchId } : { kind: ScopeKind.GLOBAL },
    })
  const signedIn = {
    ...currentUser([]),
    permissions: [
      ...(grants.global ?? []).map((code) => grant(code)),
      ...(grants.atBranch ?? []).map((code) => grant(code, Q1.id)),
      ...(grants.elsewhere ?? []).map((code) => grant(code, 'b-2')),
    ],
  }
  return renderApp(url, (router) => {
    router.service(AuthService, { getCurrentUser: () => signedIn })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    router.service(BranchService, { listBranches: () => ({ branches: [Q1] }) })
    backend(router)
  })
}

/** The open dialog (CDK overlay, outside the application root) whose title is `title`, once it shows. */
export function dialogNamed(app: RenderedApp, title: string, role: 'dialog' | 'alertdialog' = 'dialog'): Promise<HTMLElement> {
  return findBy(app, () => {
    const found = [...document.querySelectorAll<HTMLElement>(`[role="${role}"]`)].find(
      (dialog) => document.getElementById(dialog.getAttribute('aria-labelledby') ?? '')?.textContent.trim() === title,
    )
    if (!found) throw new Error(`no ${role} "${title}"`)
    return found
  })
}

/** Chooses `value` in a native select and settles the application. */
export async function choose(app: RenderedApp, select: HTMLElement, value: string): Promise<void> {
  if (!(select instanceof HTMLSelectElement)) throw new Error('not a select')
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
  await app.stable()
}

/** The body rows of `table`, each as its cells' text joined with " | ". */
export function rowTexts(table: HTMLTableElement): string[] {
  return [...table.tBodies].flatMap((body) =>
    [...body.rows].map((row) => [...row.cells].map((cell) => cell.textContent.replace(/\s+/g, ' ').trim()).join(' | ')),
  )
}
