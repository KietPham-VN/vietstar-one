import { computed, inject, Injectable, signal } from '@angular/core'
import { type Order, OrderService } from '@vietstar/api-client/operations/orders'
import { P } from '../../core/identity/permissions'
import { injectMutation } from '../../core/query/query'
import { QueryClient } from '../../core/query/query-client'
import { CurrentUser } from '../../core/session/current-user'
import { type Blocker, blocker, outcomeOf, type PendingSubmission, PendingStore } from './pending-submission'
import { PosSession } from './pos-session'

/** What navigation does with the order a first line creates. */
type OnOrder = (order: Order) => unknown

/**
 * The record and whether it is on its way, one per tab: leaving the POS during a send and coming back finds the same
 * request still running, not a second one to resend or discard.
 */
@Injectable({ providedIn: 'root' })
export class PendingState {
  readonly store = new PendingStore()
  private readonly stored = this.store.read()
  readonly record = signal(this.stored.pending)
  readonly corrupt = signal(this.stored.corrupt)
  readonly sending = signal(false)
  readonly unsaved = signal(false)
  /** A line the server refused, until the cashier has seen why, also after leaving the POS during its send. */
  readonly refused = signal<{ label: string; error: unknown } | undefined>(undefined)
}

/**
 * Sends a line, creating its order first when there is none, one at a time. Until the server has answered, the line and
 * both keys stay recorded, and the counter sends nothing else: sent again, here or after a reload, it is written once.
 */
@Injectable()
export class PosSubmission {
  private readonly session = inject(PosSession)
  private readonly currentUser = inject(CurrentUser)
  private readonly queries = inject(QueryClient)
  private readonly createOrder = injectMutation(OrderService.method.createOrder)
  private readonly addLine = injectMutation(OrderService.method.addOrderLine)
  private readonly state = inject(PendingState)
  readonly pending = this.state.record.asReadonly()
  /** The storage held a record that could not be read: a line may have been sent that nothing remembers. */
  readonly corrupt = this.state.corrupt
  readonly sending = this.state.sending.asReadonly()
  /** The record could not be stored: a reload would forget it. */
  readonly unsaved = this.state.unsaved.asReadonly()
  /** The record is being sent again from the notice. */
  readonly resending = signal(false)
  readonly refused = this.state.refused
  /** The last resend's failure, shown beside the record. */
  readonly failure = signal<unknown>(undefined)
  private readonly conflicted = signal(false)

  /** Why the record must not be sent again, if it must not. */
  readonly blocked = computed<Blocker | 'conflict' | undefined>(() => {
    const pending = this.pending()
    if (!pending) return undefined
    if (this.conflicted()) return 'conflict'
    return this.blockerAt(pending, this.session.now())
  })

  /**
   * Sends `line` into `orderId`, or into a new order. Returns the order as the server answered, or `undefined` when
   * nothing was sent: a request is in flight, or another line is still unanswered.
   */
  async submit(orderId: string | undefined, line: PendingSubmission['line'], label: string, onOrder: OnOrder): Promise<Order | undefined> {
    if (this.sending()) return undefined
    const pending = this.pending()
    // The same choice confirmed again is the retry of the unanswered one.
    if (pending) {
      const same = pending.orderId === orderId && JSON.stringify(pending.line) === JSON.stringify(line)
      return same ? this.resume(onOrder) : undefined
    }
    const branch = this.session.branch()
    const shift = this.session.shift()
    const userId = this.currentUser.user()?.id
    if (!branch || !shift || !userId) return undefined
    const next: PendingSubmission = {
      v: 1,
      id: crypto.randomUUID(),
      createdAt: Date.now(),
      userId,
      branchId: branch.id,
      branchCode: branch.code,
      shiftId: shift.id,
      orderId,
      orderKey: orderId ? undefined : crypto.randomUUID(),
      lineKey: crypto.randomUUID(),
      line,
      label,
    }
    this.conflicted.set(false)
    this.refused.set(undefined)
    this.keep(next)
    return this.run(next, false, onOrder)
  }

  /** Sends the unanswered line again with its keys, where that is still safe. */
  async resume(onOrder: OnOrder): Promise<Order | undefined> {
    const pending = this.pending()
    if (!pending || this.sending() || this.conflicted() || this.blockerAt(pending, Date.now())) return undefined
    this.resending.set(true)
    try {
      return await this.run(pending, true, onOrder)
    } finally {
      this.resending.set(false)
    }
  }

  /** The cashier has checked the order: forget the record. */
  discard(): void {
    if (this.sending()) return
    this.forget()
    this.queries.invalidate(OrderService)
  }

  private blockerAt(pending: PendingSubmission, now: number): Blocker | undefined {
    const branch = this.session.branch()
    return blocker(pending, {
      userId: this.currentUser.user()?.id,
      branchId: branch?.id,
      shiftId: this.session.shift()?.id,
      allowed: !!branch && this.currentUser.canAt(P.ordersCreate, branch.id) && this.session.inShift(),
      now,
    })
  }

  private async run(start: PendingSubmission, resend: boolean, onOrder: OnOrder): Promise<Order> {
    let pending = start
    this.state.sending.set(true)
    this.failure.set(undefined)
    try {
      let orderId = pending.orderId
      if (!orderId) {
        const { order } = await this.createOrder.mutate({
          branchId: pending.branchId,
          label: '',
          idempotencyKey: pending.orderKey,
        })
        if (!order) throw new Error('CreateOrder returned no order')
        orderId = order.id
        pending = { ...pending, orderId }
        this.keep(pending)
        await onOrder(order)
      }
      const { line, lineKey } = pending
      const { order } = await this.addLine.mutate({
        orderId,
        ...line,
        modifierIds: [...line.modifierIds],
        idempotencyKey: lineKey,
      })
      if (!order) throw new Error('AddOrderLine returned no order')
      this.forget()
      // Read again: a replayed answer is the order as it was then, and the screen that asked may be gone, its
      // successor showing the order from before the line.
      this.queries.invalidate(OrderService)
      return order
    } catch (error) {
      const outcome = outcomeOf(error, resend)
      if (outcome === 'rejected') {
        this.forget()
        this.refused.set({ label: pending.label, error })
        // The order may exist without the line, or have changed: read it again.
        this.queries.invalidate(OrderService)
      }
      if (outcome === 'conflict') this.conflicted.set(true)
      this.failure.set(error)
      throw error
    } finally {
      this.state.sending.set(false)
    }
  }

  private keep(pending: PendingSubmission): void {
    this.state.record.set(pending)
    this.state.unsaved.set(!this.state.store.save(pending))
  }

  private forget(): void {
    this.state.store.clear()
    this.state.record.set(undefined)
    this.state.unsaved.set(false)
    this.conflicted.set(false)
  }
}
