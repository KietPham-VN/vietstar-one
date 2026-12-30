// Synthetic data of the gallery: invented products, figures and people, the same on every run.
import type { MessageInitShape } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, type ConnectRouter, ConnectError } from '@connectrpc/connect'
import {
  LeadSource,
  ProductCategory,
  ProductCondition,
  type ProductImageSchema,
  ProductStatus,
  type ProductSummary,
  type ProductSummarySchema,
} from '@vietstar/api-client/catalog'
import { ContactedFilter, type LeadSchema, LeadService, type ListLeadsRequest, ZaloStatus } from '@vietstar/api-client/catalog/leads'
import { type ListProductsRequest, ProductService } from '@vietstar/api-client/catalog/products'
import { ScopeKind, UserStatus } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { LineStatus } from '@vietstar/api-client/operations/orders'
import { type DailyFiguresSchema, ReportService } from '@vietstar/api-client/operations/reports'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { matchesText } from '../../app/core/format/search-text'
import { P } from '../../app/core/identity/permissions'

type ProductInit = Exclude<MessageInitShape<typeof ProductSummarySchema>, ProductSummary> & {
  id: string
  name: string
  status: ProductStatus
}

/** A time of 20/12/2026 in Vietnam. */
const at = (hour: number, minute: number) => timestampFromDate(new Date(Date.UTC(2026, 11, 20, hour - 7, minute)))

function photo(name: string, height: number): MessageInitShape<typeof ProductImageSchema> {
  return {
    id: name,
    altText: 'Ảnh minh họa',
    width: 640,
    height,
    displayUrl: `/images/storefront/${name}-640.webp`,
    thumbnailUrl: `/images/storefront/${name}-640.webp`,
  }
}

const MODELS: readonly Omit<ProductInit, 'id' | 'status'>[] = [
  {
    name: 'Máy pha cà phê hai họng Sao Mai SM-2 điều khiển nhiệt độ độc lập cho từng họng pha, kèm bộ lọc nước đầu nguồn',
    brand: 'Sao Mai',
    model: 'SM-2 Professional',
    category: ProductCategory.ESPRESSO_MACHINE,
    condition: ProductCondition.NEW,
    priceVnd: 128_500_000n,
    cover: photo('machine-grinder', 480),
    imageCount: 4,
  },
  {
    name: 'Máy xay Hải Âu G64',
    brand: 'Hải Âu',
    model: 'G64',
    category: ProductCategory.GRINDER,
    condition: ProductCondition.REFURBISHED,
    priceVnd: 14_900_000n,
  },
  { name: 'Bộ lọc nước đầu nguồn', category: ProductCategory.WATER_TREATMENT, condition: ProductCondition.NEW },
  {
    name: 'Bộ dụng cụ pha chế',
    brand: 'Sao Mai',
    category: ProductCategory.ACCESSORY,
    condition: ProductCondition.NEW,
    priceVnd: 1_250_000n,
    cover: photo('barista-accessories', 480),
    imageCount: 1,
  },
  { name: 'Gioăng họng pha 58 mm', category: ProductCategory.SPARE_PART, condition: ProductCondition.NEW, priceVnd: 85_000n },
]
const STATUSES = [ProductStatus.PUBLISHED, ProductStatus.DRAFT, ProductStatus.PUBLISHED, ProductStatus.ARCHIVED] as const

/** 30 products: more than one page of 25. */
export const PRODUCTS: readonly ProductInit[] = STATUSES.concat(ProductStatus.DRAFT, ProductStatus.PUBLISHED).flatMap((status, batch) =>
  MODELS.map((model, index) => {
    const number = String(batch * MODELS.length + index + 1).padStart(2, '0')
    return {
      ...model,
      id: `p-${number}`,
      name: batch === 0 ? model.name : `${model.name} (lô ${String(batch + 1)})`,
      slug: `san-pham-mau-${number}`,
      status,
      version: 1n,
      updatedAt: at(9 - batch, 50 - index),
    }
  }),
)

function listProducts({ search, status, sort, pageSize, pageToken }: ListProductsRequest) {
  const key = sort.replace(/^-/, '')
  const found = PRODUCTS.filter(
    (product) =>
      (!search || matchesText(`${product.name} ${product.brand}`, search)) &&
      (status === ProductStatus.UNSPECIFIED || product.status === status),
  )
  // The fixture is listed last changed first already.
  if (key === 'name') found.sort((a, b) => a.name.localeCompare(b.name, 'vi'))
  if (key === 'price') found.sort((a, b) => Number((a.priceVnd ?? 0n) - (b.priceVnd ?? 0n)))
  if (sort.startsWith('-') ? key !== 'updated_at' : key === 'updated_at') found.reverse()
  // As the server: a missing price comes last in either direction (the sort is stable).
  if (key === 'price') found.sort((a, b) => Number(a.priceVnd === undefined) - Number(b.priceVnd === undefined))
  const from = Number(pageToken)
  const to = from + pageSize
  return { products: found.slice(from, to), nextPageToken: to < found.length ? String(to) : '' }
}

function productOf(id: string) {
  const found = PRODUCTS.find((product) => product.id === id)
  if (!found) throw new ConnectError('product not found', Code.NotFound)
  const { id: productId, name, slug, category, condition, priceVnd, status, version, updatedAt } = found
  return { id: productId, name, slug, category, condition, priceVnd, status, version, updatedAt }
}

const FIGURES: MessageInitShape<typeof DailyFiguresSchema> = {
  ordersBooked: 3,
  bookedValueVnd: 1_285_000n,
  grossSalesVnd: 964_000n,
  cashCollectionsVnd: 1_100_000n,
  prepaymentsNotServedVnd: 174_000n,
  unpaidServedSalesVnd: 38_000n,
  expectedDrawerCashVnd: 1_600_000n,
  bookings: [
    { orderId: 'o-1', number: 41n, ticket: 1, totalVnd: 926_000n, createdAt: at(7, 42) },
    { orderId: 'o-2', number: 42n, ticket: 2, totalVnd: 174_000n, createdAt: at(8, 5) },
    { orderId: 'o-3', number: 43n, ticket: 3, totalVnd: 185_000n, createdAt: at(9, 31) },
  ],
  servedLines: [
    {
      lineId: 'l-1',
      orderNumber: 41n,
      itemName: 'Cà phê sữa đá pha máy hạt rang đậm',
      variantName: 'L',
      quantity: 24,
      amountVnd: 926_000n,
      status: LineStatus.SERVED,
    },
    { lineId: 'l-2', orderNumber: 43n, itemName: 'Bạc xỉu', quantity: 1, amountVnd: 38_000n, status: LineStatus.SERVED },
  ],
  collections: [
    { paymentId: 'c-1', orderNumber: 41n, method: 'cash', amountVnd: 926_000n, succeededAt: at(7, 43) },
    { paymentId: 'c-2', orderNumber: 42n, method: 'cash', amountVnd: 174_000n, succeededAt: at(8, 6) },
  ],
  prepaidOpenLines: [
    { lineId: 'l-3', orderNumber: 42n, itemName: 'Trà đào cam sả', quantity: 6, amountVnd: 174_000n, status: LineStatus.PREPARING },
  ],
  unpaidServedLines: [{ lineId: 'l-2', orderNumber: 43n, itemName: 'Bạc xỉu', quantity: 1, amountVnd: 38_000n, status: LineStatus.SERVED }],
  drawerEntries: [
    { entryId: 'e-1', type: 'opening', amountVnd: 500_000n, recordedAt: at(6, 58) },
    { entryId: 'e-2', type: 'sale', amountVnd: 926_000n, recordedAt: at(7, 43) },
    { entryId: 'e-3', type: 'sale', amountVnd: 174_000n, recordedAt: at(8, 6) },
  ],
  stockBalances: [
    { ingredientId: 'g-1', ingredientName: 'Cà phê hạt', baseUnit: BaseUnit.GRAM, quantity: { milli: 12_840_000n }, negative: false },
    { ingredientId: 'g-2', ingredientName: 'Sữa tươi', baseUnit: BaseUnit.MILLILITRE, quantity: { milli: 8_500_500n }, negative: false },
    { ingredientId: 'g-3', ingredientName: 'Đá viên', baseUnit: BaseUnit.GRAM, quantity: { milli: -450_000n }, negative: true },
  ],
}

/** Invented people with made-up numbers. The first has a long name, the longest number and a note longer than its two lines. */
const LEADS: readonly MessageInitShape<typeof LeadSchema>[] = [
  {
    id: 'l-1',
    name: 'Nguyễn Thị Hoàng Phương Khánh Quỳnh (Cà phê mẫu Bến Nghé)',
    phone: '999900000000001',
    note: 'Cần tư vấn máy pha hai họng cho quán khoảng 120 ly một buổi sáng, đang dùng máy một họng đã cũ và muốn đổi trước Tết.',
    source: LeadSource.HOME_PAGE,
    zalo: ZaloStatus.UNCHECKED,
    createdAt: at(9, 12),
    expiresAt: at(9, 12),
    version: 1n,
  },
  {
    id: 'l-2',
    name: 'Khách Mẫu',
    phone: '0900000002',
    source: LeadSource.CONTACT_PAGE,
    zalo: ZaloStatus.FOUND,
    contactedAt: at(9, 40),
    createdAt: at(8, 30),
    expiresAt: at(8, 30),
    version: 2n,
  },
  {
    id: 'l-3',
    name: 'Trần Văn Thử',
    phone: '0900000003',
    note: 'Máy xay G64',
    source: LeadSource.HOME_PAGE,
    zalo: ZaloStatus.NOT_FOUND,
    createdAt: at(7, 5),
    expiresAt: at(7, 5),
    version: 1n,
  },
]

function listLeads({ zalo, contacted }: ListLeadsRequest) {
  return {
    leads: LEADS.filter(
      (lead) =>
        (zalo === ZaloStatus.UNSPECIFIED || lead.zalo === zalo) &&
        (contacted === ContactedFilter.UNSPECIFIED || (contacted === ContactedFilter.CONTACTED) === !!lead.contactedAt),
    ),
  }
}

export function galleryBackend(router: ConnectRouter): void {
  router.service(AuthService, {
    getCurrentUser: () => ({
      user: { id: 'u-1', username: 'nhanvien.mau', displayName: 'Nhân viên Mẫu', status: UserStatus.ACTIVE, version: 1n },
      permissions: [P.branchesRead, P.reportsSales, P.leadsRead, P.leadsManage, P.leadsDelete].map((code) => ({
        code,
        scope: { kind: ScopeKind.GLOBAL },
      })),
    }),
  })
  router.service(ProductService, {
    listProducts,
    getProduct: ({ productId }) => ({ product: productOf(productId) }),
    createProduct: () => ({ product: productOf('p-01') }),
    archiveProduct: ({ productId }) => ({ product: { ...productOf(productId), status: ProductStatus.ARCHIVED, version: 2n } }),
  })
  router.service(LeadService, { listLeads })
  router.service(BranchService, {
    listBranches: () => ({
      branches: [{ id: 'b-1', code: 'Q1', name: 'Quận 1', timeZone: 'Asia/Ho_Chi_Minh', active: true, version: 1n }],
    }),
  })
  router.service(ReportService, {
    getDailyFigures: ({ branchId, businessDate }) => ({ figures: { ...FIGURES, branchId, businessDate } }),
  })
}
