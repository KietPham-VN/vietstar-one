import { isPlatformBrowser } from '@angular/common'
import { computed, effect, inject, Injectable, PLATFORM_ID, signal, untracked } from '@angular/core'
import { Code, createClient } from '@connectrpc/connect'
import type { EffectivePermission, User } from '@vietstar/api-client/identity'
import { AuthService, type SessionLifetime } from '@vietstar/api-client/identity/auth'
import { API_TRANSPORT } from '../api/api-transport'
import { hasCode } from '../errors'
import { type BranchReach, branchesWith, holdsAt, holdsSomewhere, type PermissionCode } from '../identity/permissions'
import { QueryClient } from '../query/query-client'
import { sessionDeadlines, watchSessionExpiry } from './session-expiry-watch'

export interface CurrentUserState {
  user: User
  permissions: readonly EffectivePermission[]
  session?: SessionLifetime
  /** When the response arrived (epoch ms): the session's lifetime is relative to it. */
  receivedAt: number
}

/** What loading the current user found. */
export type SessionCheck = 'signed-in' | 'signed-out' | 'unavailable'

/**
 * The signed-in user (GetCurrentUser, which also yields the CSRF token after a
 * reload), loaded by the staff routes' guard before any staff page and shared
 * by the shell and the pages. Permission checks here are UX only; the server
 * authorizes every call.
 *
 * The user belongs to the session generation it was loaded in, so it is gone
 * as soon as the session ends (`QueryClient.clear`). It loads again when an
 * access change invalidates AuthService, and in the browser it watches the
 * session's lifetime: once the session can have ended on the server, it
 * checks, and an Unauthenticated answer starts the global expiry handling.
 */
@Injectable({ providedIn: 'root' })
export class CurrentUser {
  private readonly auth = createClient(AuthService, inject(API_TRANSPORT))
  private readonly queries = inject(QueryClient)
  private readonly loaded = signal<{ generation: number; state: CurrentUserState } | null>(null)
  private readonly failure = signal<unknown>(undefined)
  private loading: Promise<SessionCheck> | undefined

  readonly value = computed(() => {
    const loaded = this.loaded()
    return loaded?.generation === this.queries.generation() ? loaded.state : null
  })
  readonly user = computed(() => this.value()?.user)
  readonly permissions = computed(() => this.value()?.permissions ?? [])
  /** Why the last load failed, other than a missing session. */
  readonly error = this.failure.asReadonly()

  constructor() {
    let revision: number | undefined
    effect(() => {
      const next = this.queries.revision(AuthService)
      if (revision !== undefined && next !== revision && untracked(this.value)) void this.load()
      revision = next
    })
    if (!isPlatformBrowser(inject(PLATFORM_ID))) return
    effect((onCleanup) => {
      const state = this.value()
      const deadlines = state && sessionDeadlines(state.session, state.receivedAt)
      if (!state || !deadlines) return
      onCleanup(
        watchSessionExpiry(deadlines, state.receivedAt, () => {
          void this.load()
        }),
      )
    })
  }

  /**
   * Whether the user holds the permission at Global or at some branch: what opens a page, a navigation item or a
   * company-wide action (company-wide permissions are held at Global only). Actions on one branch use `canAt`.
   */
  can(code: PermissionCode): boolean {
    return holdsSomewhere(this.permissions(), code)
  }

  /** Whether the user holds the permission at the branch: a Global grant or a grant at that branch. */
  canAt(code: PermissionCode, branchId: string): boolean {
    return holdsAt(this.permissions(), code, branchId)
  }

  /** The branches where the user holds the permission: all of them, or a set of identifiers. */
  branchesWith(code: PermissionCode): BranchReach {
    return branchesWith(this.permissions(), code)
  }

  /** The user, loading it unless known. */
  ensure(): Promise<SessionCheck> {
    return this.value() ? Promise.resolve('signed-in') : this.load()
  }

  /** Loads the user again; concurrent callers share one request. */
  load(): Promise<SessionCheck> {
    this.loading ??= this.fetch().finally(() => {
      this.loading = undefined
    })
    return this.loading
  }

  private async fetch(): Promise<SessionCheck> {
    const generation = this.queries.generation()
    try {
      const response = await this.queries.load((signal) => this.auth.getCurrentUser({}, { signal }), new AbortController().signal)
      // The session ended while the request ran.
      if (generation !== this.queries.generation()) return 'signed-out'
      const { user, permissions, session } = response
      if (!user) {
        this.failure.set(new Error('GetCurrentUser answered without a user'))
        return 'unavailable'
      }
      this.loaded.set({ generation, state: { user, permissions, session, receivedAt: Date.now() } })
      this.failure.set(undefined)
      return 'signed-in'
    } catch (error) {
      if (hasCode(error, Code.Unauthenticated)) return 'signed-out'
      this.failure.set(error)
      return 'unavailable'
    }
  }
}
