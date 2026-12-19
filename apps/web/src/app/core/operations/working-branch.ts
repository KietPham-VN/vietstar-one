import { isPlatformBrowser } from '@angular/common'
import { computed, effect, inject, Injectable, PLATFORM_ID, signal, type Signal, untracked } from '@angular/core'
import type { Branch } from '@vietstar/api-client/operations/branches'
import type { PermissionCode } from '../identity/permissions'
import { CurrentUser } from '../session/current-user'

const STORAGE_PREFIX = 'vs.working-branch.'

/**
 * The branch the user works at (ADR 0014, point 6): chosen on any branch page, kept in this browser for this user,
 * and never sent to the server as a fact: every request names its branch and the server checks it. It is only a
 * preference, revalidated on every use against the branches the user may work at now.
 */
@Injectable({ providedIn: 'root' })
export class WorkingBranch {
  private readonly currentUser = inject(CurrentUser)
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID))
  private readonly chosen = signal<ReadonlyMap<string, string>>(new Map())

  /** The identifier of the branch last chosen by the signed-in user, if any. */
  readonly id = computed(() => {
    const user = this.currentUser.user()?.id
    if (!user) return undefined
    return this.chosen().get(user) ?? this.stored(user)
  })

  select(branchId: string): void {
    const user = this.currentUser.user()?.id
    if (!user || this.id() === branchId) return
    this.chosen.update((map) => new Map(map).set(user, branchId))
    if (!this.browser) return
    try {
      localStorage.setItem(STORAGE_PREFIX + user, branchId)
    } catch {
      // Storage refused (private mode, quota): the choice lasts for this tab.
    }
  }

  private stored(user: string): string | undefined {
    if (!this.browser) return undefined
    try {
      return localStorage.getItem(STORAGE_PREFIX + user) ?? undefined
    } catch {
      return undefined
    }
  }
}

/** The branch a page works at, the branches it may offer, and a branch asked for that the user cannot use. */
export interface BranchChoice {
  readonly branch: Branch | undefined
  readonly options: readonly Branch[]
  /** The code asked for in the address when it is unknown, inactive (for work) or not authorized. */
  readonly unavailable: string | undefined
}

/**
 * The branch a page works at for `permission`. The options are the branches of `branches` (already filtered by the
 * server to those the user may read) where the user holds `permission`; `activeOnly` leaves out deactivated branches,
 * for pages that start work. The branch is the one named by `requested` (the address), else the working branch, else
 * the only option; with several options and no choice the user picks one. A requested branch outside the options is
 * reported, never used. Everything is recomputed when the branch list or the user's permissions change, so a revoked
 * or deactivated branch drops out on its own. The branch in use becomes the working branch.
 */
export function workingBranch(
  branches: Signal<readonly Branch[]>,
  permission: PermissionCode,
  requested: Signal<string | undefined>,
  options: { activeOnly?: boolean } = {},
): Signal<BranchChoice> {
  const currentUser = inject(CurrentUser)
  const working = inject(WorkingBranch)
  const choice = computed((): BranchChoice => {
    const offered = branches().filter((branch) => (!options.activeOnly || branch.active) && currentUser.canAt(permission, branch.id))
    const code = requested()
    if (code) {
      const asked = offered.find((branch) => branch.code === code)
      return { branch: asked, options: offered, unavailable: asked ? undefined : code }
    }
    const branch = offered.find((candidate) => candidate.id === working.id()) ?? (offered.length === 1 ? offered[0] : undefined)
    return { branch, options: offered, unavailable: undefined }
  })
  // The branch a page works at becomes the working branch, whether picked or named by a link.
  effect(() => {
    const branch = choice().branch
    if (branch) {
      untracked(() => {
        working.select(branch.id)
      })
    }
  })
  return choice
}
