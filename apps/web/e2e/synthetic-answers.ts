import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { LeadSource } from '@vietstar/api-client/catalog'
import { ZaloStatus } from '@vietstar/api-client/catalog/leads'
import { StockMovementType } from '@vietstar/api-client/operations/inventory'
import { BaseUnit } from '@vietstar/api-client/operations/values'

// Invented answers for holdRpc (held-rpc.ts): no real person, branch or figure.
const at = (hour: number) => timestampFromDate(new Date(Date.UTC(2026, 11, 20, hour)))

/** One of several branches a test switches between. */
export const branch = (n: number) => ({
  id: `b-${String(n)}`,
  code: `E2E-${String(n)}`,
  name: `Chi nhánh thử ${String(n)}`,
  timeZone: 'Asia/Ho_Chi_Minh',
  active: true,
  version: 1n,
})
export const BRANCHES = {
  branches: [{ id: 'b-1', code: 'E2E-A', name: 'Chi nhánh thử nghiệm', timeZone: 'Asia/Ho_Chi_Minh', active: true, version: 1n }],
}
export const STOCK = ['Cà phê hạt', 'Sữa đặc', 'Đá viên'].map((ingredientName, index) => ({
  ingredientId: `g-${String(index)}`,
  ingredientName,
  baseUnit: BaseUnit.GRAM,
  quantity: { milli: BigInt(index - 1) * 450_000n },
  negative: index === 0,
}))
export const FIGURES = {
  figures: {
    branchId: 'b-1',
    businessDate: '2026-12-20',
    ordersBooked: 2,
    bookedValueVnd: 116_000n,
    grossSalesVnd: 58_000n,
    cashCollectionsVnd: 87_000n,
    prepaymentsNotServedVnd: 29_000n,
    expectedDrawerCashVnd: 587_000n,
    bookings: [1, 2, 3].map((n) => ({ orderId: `o-${String(n)}`, number: BigInt(n), ticket: n, totalVnd: 58_000n, createdAt: at(n) })),
    drawerEntries: [{ entryId: 'e-1', type: 'opening', amountVnd: 500_000n, recordedAt: at(0) }],
    stockBalances: STOCK,
  },
}
export const LEADS = {
  leads: [1, 2, 3].map((n) => ({
    id: `l-${String(n)}`,
    name: `Khách thử ${String(n)}`,
    phone: '0900000000',
    // A short note: a longer one makes its row taller, which no placeholder can know.
    note: 'Máy pha hai group',
    source: LeadSource.HOME_PAGE,
    zalo: ZaloStatus.UNCHECKED,
    createdAt: at(n),
    expiresAt: at(n),
    version: 1n,
  })),
}
export const MOVEMENTS = {
  movements: [1, 2].map((n) => ({
    id: `m-${String(n)}`,
    ingredientId: 'g-0',
    type: StockMovementType.RECEIPT,
    quantity: { milli: 5_000n },
    balanceAfter: { milli: 5_000n },
    occurredAt: at(n),
  })),
}
