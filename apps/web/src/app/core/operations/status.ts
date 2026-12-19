import { LineStatus, PaymentStatus } from '@vietstar/api-client/operations/orders'

const LINE_STATUS_LABELS: Readonly<Partial<Record<LineStatus, string>>> = {
  [LineStatus.UNSPECIFIED]: '',
  [LineStatus.CREATED]: 'Chờ pha',
  [LineStatus.PREPARING]: 'Đang pha',
  [LineStatus.PREPARED]: 'Đã pha xong',
  [LineStatus.SERVED]: 'Đã giao khách',
}

/** The preparation status of a line, or of an order (its least advanced line). */
export function lineStatusLabel(status: LineStatus): string {
  return LINE_STATUS_LABELS[status] ?? ''
}

/** "Đã thanh toán" or "Chưa thanh toán". */
export function paymentStatusLabel(status: PaymentStatus): string {
  return status === PaymentStatus.PAID ? 'Đã thanh toán' : 'Chưa thanh toán'
}

/** `Vé 17 · Q1-0042`-style order references: the ticket of the day and the branch's order number. */
export function orderNumber(branchCode: string, number: bigint): string {
  return `${branchCode}-${number.toString().padStart(4, '0')}`
}
