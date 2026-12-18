import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core'
import { Code } from '@connectrpc/connect'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { ShiftService } from '@vietstar/api-client/operations/shifts'
import { connectCode } from '../../core/errors'
import { injectQuery } from '../../core/query/query'
import { CurrentUser } from '../../core/session/current-user'

/** Failures that mean the server was not reached, or did not answer in time: nothing can be known to be saved. */
const UNREACHABLE = new Set([Code.Unavailable, Code.DeadlineExceeded, Code.Unknown])

export function isUnreachable(error: unknown): boolean {
  const code = connectCode(error)
  return code !== undefined && UNREACHABLE.has(code)
}

/**
 * What the POS frame and its pages share: the branch the address names, its open shift, a clock, and whether the
 * server could be reached by the last call. Provided by the frame, so it lives as long as the POS is open.
 */
@Injectable()
export class PosSession {
  private readonly currentUser = inject(CurrentUser)
  /** The branch code of the page shown (`/pos/:branch`), set by that page. */
  readonly branchCode = signal<string | undefined>(undefined)
  readonly branchesQuery = injectQuery(() => ({ method: BranchService.method.listBranches, input: {} }))
  readonly branches = computed(() => (this.branchesQuery.data()?.branches ?? []).filter((branch) => branch.active))
  readonly branch = computed(() => this.branches().find((branch) => branch.code === this.branchCode()))
  readonly shiftQuery = injectQuery(() => {
    const branch = this.branch()
    return branch ? { method: ShiftService.method.getCurrentShift, input: { branchId: branch.id } } : null
  })
  readonly shift = computed(() => this.shiftQuery.data()?.shift)
  /** The signed-in user opened the shift or takes part in it (06.1: only the opener does). */
  readonly inShift = computed(() => {
    const id = this.currentUser.user()?.id
    return !!id && (this.shift()?.participantIds ?? []).includes(id)
  })
  readonly userName = computed(() => this.currentUser.user()?.displayName || this.currentUser.user()?.username || '')

  /** Now, to the minute: the bar's clock and the preparation cards' waiting time. */
  readonly now = signal(Date.now())
  /** The last call failed without reaching the server; cleared by the next answer. */
  readonly unreachable = signal(false)

  constructor() {
    const timer = setInterval(() => {
      this.now.set(Date.now())
    }, 15_000)
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer)
    })
  }

  /** Records how a call ended, for the server-unreachable banner. */
  report(error: unknown): void {
    this.unreachable.set(error !== undefined && isUnreachable(error))
  }
}
