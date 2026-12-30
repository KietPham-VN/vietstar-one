import type { Timestamp } from '@bufbuild/protobuf/wkt'
import { LineStatus, type Order, type PaymentStatus } from '@vietstar/api-client/operations/orders'
import { modifierNames } from './modifier-choice'

/** One card of the preparation list: an order line still to prepare or serve. */
export interface PrepCard {
  lineId: string
  orderId: string
  ticket: number
  item: string
  variant: string
  /** The names of the modifiers the customer chose; empty without any. */
  modifiers: string
  quantity: number
  note: string
  status: LineStatus
  payment: PaymentStatus
  /** When the order was created: a line has no time of its own before preparation starts. */
  orderedAt?: Timestamp
  version: bigint
  /** Another employee changed this line since it was shown; the card stays until the next deliberate refresh. */
  changedElsewhere: boolean
}

function cardsOf(order: Order): PrepCard[] {
  return order.lines
    .filter((line) => line.status !== LineStatus.SERVED && line.status !== LineStatus.UNSPECIFIED)
    .toSorted((a, b) => a.lineNo - b.lineNo)
    .map((line) => ({
      lineId: line.id,
      orderId: order.id,
      ticket: order.ticket,
      item: line.itemName,
      variant: line.variantName,
      modifiers: modifierNames(line),
      quantity: line.quantity,
      note: line.note,
      status: line.status,
      payment: order.paymentStatus,
      orderedAt: order.createdAt,
      version: line.version,
      changedElsewhere: false,
    }))
}

/** A fresh list from ListActiveOrders (oldest order first): every line not yet served. */
export function freshBoard(orders: readonly Order[]): PrepCard[] {
  return orders.flatMap(cardsOf)
}

/**
 * The list after a poll, without moving anything under the user's finger (W8 §3.4): cards keep their place and state;
 * a card whose line changed or left the list in a way this screen did not cause is marked; new lines go at the end.
 * `own` holds the line versions this screen's own actions produced.
 */
export function mergeBoard(current: readonly PrepCard[], orders: readonly Order[], own: ReadonlyMap<string, bigint>): PrepCard[] {
  const latest = new Map(orders.flatMap((order) => order.lines.map((line) => [line.id, { order, line }] as const)))
  const shown = new Set(current.map((card) => card.lineId))
  const kept = current.map((card) => {
    const now = latest.get(card.lineId)
    const ours = own.get(card.lineId)
    // A line that left the list was served; only a card already showing that needs no notice, whoever acted before.
    if (!now) return card.status === LineStatus.SERVED ? card : { ...card, changedElsewhere: true }
    // A poll sent before this screen's own action and answered after it carries an older version: nothing changed.
    if (ours !== undefined && now.line.version < ours) return card
    const changed = now.line.version !== card.version && now.line.version !== ours
    return changed ? { ...card, changedElsewhere: true } : { ...card, payment: now.order.paymentStatus }
  })
  const added = freshBoard(orders).filter((card) => !shown.has(card.lineId))
  return [...kept, ...added]
}

/** The list after this screen's own action: the order's lines take the server's answer in place. */
export function applyOrder(current: readonly PrepCard[], order: Order): PrepCard[] {
  const lines = new Map(order.lines.map((line) => [line.id, line]))
  return current.map((card) => {
    const line = card.orderId === order.id ? lines.get(card.lineId) : undefined
    return line ? { ...card, status: line.status, version: line.version, payment: order.paymentStatus, changedElsewhere: false } : card
  })
}

/** The filters of the list, with the statuses each shows. */
export const PREP_FILTERS = [
  // A line served from this screen stays in place, done, until the next refresh.
  { id: 'all', label: 'Tất cả', statuses: [LineStatus.CREATED, LineStatus.PREPARING, LineStatus.PREPARED, LineStatus.SERVED] },
  { id: 'created', label: 'Chờ pha', statuses: [LineStatus.CREATED] },
  { id: 'preparing', label: 'Đang pha', statuses: [LineStatus.PREPARING] },
  { id: 'prepared', label: 'Chờ giao', statuses: [LineStatus.PREPARED] },
] as const

export type PrepFilter = (typeof PREP_FILTERS)[number]['id']

/** Whole minutes since `at`, never negative. */
export function waitingMinutes(at: Timestamp | undefined, now: number): number {
  if (!at) return 0
  return Math.max(0, Math.floor((now - Number(at.seconds) * 1000) / 60_000))
}
