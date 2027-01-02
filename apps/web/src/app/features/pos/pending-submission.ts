import { Code } from '@connectrpc/connect'
import { connectCode } from '../../core/errors'
import { isTransient } from '../../core/forms/idempotency'

/**
 * The one line being sent, kept in the tab's storage until the server has answered for it, so a reload in the middle
 * sends it again with the same keys. It holds what the two requests need and nothing else about the user.
 */
export interface PendingSubmission {
  readonly v: 1
  readonly id: string
  readonly createdAt: number
  readonly userId: string
  readonly branchId: string
  readonly branchCode: string
  readonly shiftId: string
  /** The order the line goes into; absent while that order is being created. */
  readonly orderId?: string
  readonly orderKey?: string
  readonly lineKey: string
  readonly line: {
    readonly variantId: string
    readonly quantity: number
    readonly note: string
    readonly modifierIds: readonly string[]
  }
  /** What the cashier confirmed, as words: "2 × Cà phê sữa · M". */
  readonly label: string
}

/** The server keeps a command's receipt for 24 hours; half of that leaves room for clocks that disagree. */
export const RECOVERY_WINDOW_MS = 12 * 3_600_000
const CLOCK_SLACK_MS = 60_000
const STORAGE_KEY = 'vs.pos.pending'

export function stageOf(pending: PendingSubmission): 'CREATING_ORDER' | 'ADDING_LINE' {
  return pending.orderId ? 'ADDING_LINE' : 'CREATING_ORDER'
}

export type Blocker = 'expired' | 'user' | 'branch' | 'shift' | 'permission'

export interface RecoveryContext {
  readonly userId: string | undefined
  readonly branchId: string | undefined
  readonly shiftId: string | undefined
  readonly allowed: boolean
  readonly now: number
}

/** Why `pending` must not be sent again here and now, if it must not. */
export function blocker(pending: PendingSubmission, context: RecoveryContext): Blocker | undefined {
  const age = context.now - pending.createdAt
  if (age >= RECOVERY_WINDOW_MS || age < -CLOCK_SLACK_MS) return 'expired'
  if (pending.userId !== context.userId) return 'user'
  if (pending.branchId !== context.branchId) return 'branch'
  if (pending.shiftId !== context.shiftId) return 'shift'
  return context.allowed ? undefined : 'permission'
}

export type Outcome = 'rejected' | 'unknown' | 'signed-out' | 'conflict'

/** What `error` says about a command: refused for good, or possibly done. */
export function outcomeOf(error: unknown, resend: boolean): Outcome {
  const code = connectCode(error)
  if (code === Code.Unauthenticated) return 'signed-out'
  // ErrorCode.Conflict: the key was already used for other inputs.
  if (code === Code.AlreadyExists) return 'conflict'
  if (code === undefined || isTransient(error)) return 'unknown'
  // The server checks these before it looks for a receipt, so a resend learns nothing about the first send.
  if (resend && (code === Code.PermissionDenied || code === Code.ResourceExhausted || code === Code.Aborted)) return 'unknown'
  return 'rejected'
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const isOptionalText = (value: unknown) => value === undefined || isText(value)

function isPending(value: unknown): value is PendingSubmission {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Partial<Record<keyof PendingSubmission, unknown>>
  const line = record.line as Partial<Record<keyof PendingSubmission['line'], unknown>> | undefined
  return (
    record.v === 1 &&
    [record.id, record.userId, record.branchId, record.branchCode, record.shiftId, record.lineKey, record.label].every(isText) &&
    isOptionalText(record.orderId) &&
    isOptionalText(record.orderKey) &&
    (isText(record.orderId) || isText(record.orderKey)) &&
    typeof record.createdAt === 'number' &&
    isText(line?.variantId) &&
    typeof line.quantity === 'number' &&
    typeof line.note === 'string' &&
    Array.isArray(line.modifierIds) &&
    line.modifierIds.every(isText)
  )
}

/** The tab's storage of the record. Storage may be missing, full or refused: nothing here throws. */
export class PendingStore {
  read(): { pending?: PendingSubmission; corrupt: boolean } {
    let stored: string | null
    try {
      stored = sessionStorage.getItem(STORAGE_KEY)
    } catch {
      return { corrupt: false }
    }
    if (stored === null) return { corrupt: false }
    try {
      const value: unknown = JSON.parse(stored)
      if (isPending(value)) return { pending: value, corrupt: false }
    } catch {
      // Not JSON: unreadable, as below.
    }
    this.clear()
    return { corrupt: true }
  }

  /** Whether the record is now stored. */
  save(pending: PendingSubmission): boolean {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(pending))
      return true
    } catch {
      return false
    }
  }

  clear(): void {
    try {
      sessionStorage.removeItem(STORAGE_KEY)
    } catch {
      // Nothing to remove from a storage that cannot be used.
    }
  }
}
