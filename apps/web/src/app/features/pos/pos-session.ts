import { computed, DestroyRef, effect, inject, Injectable, signal, untracked } from '@angular/core'
import { Code } from '@connectrpc/connect'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { ShiftService } from '@vietstar/api-client/operations/shifts'
import { connectCode } from '../../core/errors'
import { IdempotencyKey } from '../../core/forms/idempotency'
import { injectQuery } from '../../core/query/query'
import type { PermissionCode } from '../../core/identity/permissions'
import { STAFF_ROUTES } from '../../core/routing/staff-routes'
import { WorkingBranch } from '../../core/operations/working-branch'
import { CurrentUser } from '../../core/session/current-user'
import { combineQueries } from '../../shared/ui/query-state'

/** Failures that mean the server was not reached, or did not answer in time: nothing can be known to be saved. */
const UNREACHABLE = new Set([Code.Unavailable, Code.DeadlineExceeded, Code.Unknown])

export function isUnreachable(error: unknown): boolean {
  const code = connectCode(error)
  return code !== undefined && UNREACHABLE.has(code)
}

/** The POS pages a user switches between, by their staff route. */
export const POS_MODES = { sell: 'pos/:branch', prepare: 'pos/:branch/preparation', history: 'pos/:branch/orders' } as const
export type PosMode = keyof typeof POS_MODES

/** The `date` and `payment` parameters of the order history. */
export interface HistoryFilters {
  readonly date?: string
  readonly payment?: string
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
  /** The permission the page shown works under (selling or preparation), set by that page with its branch. */
  readonly permission = signal<PermissionCode | undefined>(undefined)
  readonly branchesQuery = injectQuery(() => ({ method: BranchService.method.listBranches, input: {} }))
  readonly branches = computed(() => (this.branchesQuery.data()?.branches ?? []).filter((branch) => branch.active))
  /**
   * The branch the address names, when it is active and the user holds the page's permission there (ADR 0014): a
   * branch they cannot work at is treated as not found, and nothing of it is loaded.
   */
  readonly branch = computed(() => {
    const permission = this.permission()
    return this.branches().find(
      (branch) => branch.code === this.branchCode() && !!permission && this.currentUser.canAt(permission, branch.id),
    )
  })
  readonly shiftQuery = injectQuery(() => {
    const branch = this.branch()
    return branch ? { method: ShiftService.method.getCurrentShift, input: { branchId: branch.id } } : null
  })
  /** The branch and its shift, as the counter waits for both. */
  readonly counter = combineQueries(this.branchesQuery, this.shiftQuery)
  readonly shift = computed(() => this.shiftQuery.data()?.shift)
  /** The signed-in user opened the shift or takes part in it (06.1: only the opener does). */
  readonly inShift = computed(() => {
    const id = this.currentUser.user()?.id
    return !!id && (this.shift()?.participantIds ?? []).includes(id)
  })
  readonly userName = computed(() => this.currentUser.user()?.displayName || this.currentUser.user()?.username || '')

  /** Now, to the minute: the bar's clock and the preparation cards' waiting time. */
  readonly now = signal(Date.now())
  /**
   * The order the counter creates next: renewed for each new order, and kept with the keys below, so a retry after a
   * lost answer finds the order already created.
   */
  orderAttempt = crypto.randomUUID()
  /**
   * The POS commands' idempotency keys, by purpose, kept as long as the POS is open rather than as long as a screen: a
   * failed branch, shift or user reload replaces the screen, and a command whose answer was lost must be sent again
   * with its first key (each key renews itself for any other input).
   */
  private readonly keys = new Map<string, IdempotencyKey>()
  /**
   * The cash payment whose answer was lost (its key is kept): the order and the amount the cashier confirmed. Sending
   * it again returns the payment the server may already have taken, even once the order shows as paid, so the cashier
   * sees the server's change. Cleared by an answer.
   */
  readonly pendingCash = signal<{ orderId: string; receivedVnd: bigint } | undefined>(undefined)

  /** The filters the order history last showed at each branch (by code), so the way back to it keeps them. */
  readonly historyFilters = signal<Readonly<Record<string, HistoryFilters>>>({})

  /** The last call failed without reaching the server; cleared by the next answer. */
  readonly unreachable = signal(false)
  /** The banner's "Thử lại" reloads the branch and the shift; the banner stays until they answer. */
  private readonly rechecking = signal(false)
  private recheckStarted = false

  /** The key of the POS command named `purpose` (`line`, `cash`, `open-shift`, a preparation line's action). */
  key(purpose: string): IdempotencyKey {
    let key = this.keys.get(purpose)
    if (!key) {
      key = new IdempotencyKey()
      this.keys.set(purpose, key)
    }
    return key
  }

  constructor() {
    const working = inject(WorkingBranch)
    effect(() => {
      const branch = this.branch()
      if (branch) {
        untracked(() => {
          working.select(branch.id)
        })
      }
    })
    const timer = setInterval(() => {
      this.now.set(Date.now())
    }, 15_000)
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer)
    })
    effect(() => {
      if (!this.rechecking()) return
      const queries = [this.branchesQuery, this.shiftQuery]
      if (queries.some((query) => query.isFetching())) {
        this.recheckStarted = true
        return
      }
      if (!this.recheckStarted) return
      const error = queries.find((query) => query.isError())?.error()
      untracked(() => {
        this.report(error)
        this.recheckStarted = false
        this.rechecking.set(false)
      })
    })
  }

  /**
   * Whether the user may open a POS page: its own permission at the branch (anywhere while no branch is known), and
   * the lookups its route needs, as the route guard checks them. A link is offered only where it opens.
   */
  mayOpen(mode: PosMode, branchId?: string): boolean {
    const route = STAFF_ROUTES.find((candidate) => candidate.path === POS_MODES[mode])
    const own = route?.permission
    if (!route || !own) return false
    const held = branchId === undefined ? this.currentUser.can(own) : this.currentUser.canAt(own, branchId)
    return held && (route.needs ?? []).every((code) => this.currentUser.can(code))
  }

  /** Reloads the branch and the shift; the banner clears only when the server answers. */
  recheck(): void {
    this.recheckStarted = false
    this.rechecking.set(true)
    this.branchesQuery.refetch()
    this.shiftQuery.refetch()
  }

  /** Records how a call ended, for the server-unreachable banner. */
  report(error: unknown): void {
    this.unreachable.set(error !== undefined && isUnreachable(error))
  }
}
