import { join } from 'node:path'
import type { DescMessage, DescMethodUnary, MessageInitShape } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { test as base, expect, type Page } from '@playwright/test'
import { ProductCategory, ProductStatus } from '@vietstar/api-client/catalog'
import { LeadService } from '@vietstar/api-client/catalog/leads'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { GrantSource, ScopeKind, UserStatus } from '@vietstar/api-client/identity'
import { AuditService } from '@vietstar/api-client/identity/audit'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { SessionKind, SessionService } from '@vietstar/api-client/identity/sessions'
import { UserService } from '@vietstar/api-client/identity/users'
import { OperationalAuditService } from '@vietstar/api-client/operations/audit'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { IngredientKind, InventoryService, StockMovementType } from '@vietstar/api-client/operations/inventory'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { RecipeService } from '@vietstar/api-client/operations/recipes'
import { ReportService } from '@vietstar/api-client/operations/reports'
import { BaseUnit, EnteredUnit } from '@vietstar/api-client/operations/values'
import { SystemService } from '@vietstar/api-client/system'
import { P } from '../../src/app/core/identity/permissions'
import { holdRpc } from '../held-rpc'
import { serveBuild } from '../static-build'
import { FIGURES, LEADS } from '../synthetic-answers'

// The staff application's own pages, from its production build, over invented answers with long Vietnamese names: what
// the reference gallery cannot show, since it holds only the screens to copy from.

/** Written by `bun run build`. */
const BUILD = join(import.meta.dirname, '../../dist/web/browser')
const at = (hour: number) => timestampFromDate(new Date(Date.UTC(2026, 11, 20, hour)))
const GLOBAL = { kind: ScopeKind.GLOBAL }
const AT_BRANCH = { kind: ScopeKind.BRANCH, resourceId: 'b-1' }

const USER = {
  id: 'u-1',
  username: 'nguyen.thi.hoang.phuong.khanh.quynh',
  email: 'nguyen.thi.hoang.phuong.khanh.quynh@vietstar.example',
  displayName: 'Nguyễn Thị Hoàng Phương Khánh Quỳnh',
  status: UserStatus.PENDING_ACTIVATION,
  version: 1n,
  createdAt: at(1),
  updatedAt: at(2),
}
/** A name of 100 characters. */
export const LONG_PRODUCT = 'Máy pha cà phê hai họng Sao Mai SM-22 điều khiển nhiệt độ độc lập cho từng họng pha, kèm bộ lọc nước'
const PRODUCT = {
  id: 'p-1',
  slug: 'may-pha-ca-phe-hai-hong-sao-mai-sm-22-dieu-khien-nhiet-do-doc-lap-cho-tung-hong-pha',
  name: LONG_PRODUCT,
  brand: 'Sao Mai',
  category: ProductCategory.ESPRESSO_MACHINE,
  status: ProductStatus.PUBLISHED,
  priceVnd: 128_500_000n,
  updatedAt: at(3),
  version: 1n,
}
/** Any picture, without a request. */
const PIXEL = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 3"/>')}`
const LEAD_NOTES = [
  'Cần tư vấn máy pha hai group cho quán mới mở, kèm máy xay và bộ lọc nước.',
  'Quán đang dùng một máy cũ hay hỏng. Cần xem trước hai mẫu máy, giá thuê theo tháng, thời gian lắp đặt, bảo hành và nơi sửa chữa gần quán nhất.\nGọi sau 17 giờ.',
]
const ROLE = {
  id: 'r-1',
  name: 'Quản lý ca tối chi nhánh Nguyễn Thị Minh Khai',
  description: 'Mở và đóng ca, xem tồn kho, nhập kho và đánh dấu món hết hàng tại chi nhánh được giao.',
  permissionCodes: [P.stockRead, P.stockReceive, P.branchesRead],
  version: 1n,
}
const BRANCH = {
  id: 'b-1',
  code: 'Q1-NTMK',
  name: 'Vietstar Coffee Nguyễn Thị Minh Khai',
  address: '123 Nguyễn Thị Minh Khai, phường Bến Thành, Thành phố Hồ Chí Minh',
  timeZone: 'Asia/Ho_Chi_Minh',
  active: true,
  version: 1n,
}
const INGREDIENT = {
  id: 'g-1',
  name: 'Cà phê hạt rang đậm Buôn Ma Thuột phối trộn',
  baseUnit: BaseUnit.GRAM,
  kind: IngredientKind.RAW,
  active: true,
  version: 1n,
  packUnits: [
    { id: 'k-1', name: 'Bao lớn', factor: { milli: 60_000_000n }, active: true },
    { id: 'k-2', name: 'Hộp giấy', factor: { milli: 500_000n }, active: false },
  ],
}
const ITEM = {
  id: 'i-1',
  categoryId: 'c-1',
  name: 'Cà phê sữa đá Sài Gòn pha máy đặc biệt',
  active: true,
  version: 1n,
  variants: [
    { id: 'v-1', name: 'M', priceVnd: 29_000n, active: true },
    { id: 'v-2', name: 'Lớn', priceVnd: 1_035_000n, active: false },
  ],
}
const GROUP = {
  id: 'mg-1',
  name: 'Topping theo mùa dùng thêm',
  minSelected: 0,
  maxSelected: 3,
  active: true,
  version: 1n,
  modifiers: [
    { id: 'm-1', name: 'Trân châu trắng đường đen', priceVnd: 10_000n, active: true },
    { id: 'm-2', name: 'Kem phô mai muối biển', priceVnd: 15_000n, active: false },
  ],
}
const LISTED_GROUP = {
  groupId: GROUP.id,
  name: GROUP.name,
  maxSelected: 3,
  modifiers: GROUP.modifiers.map(({ id, name, priceVnd }) => ({ modifierId: id, name, priceVnd, soldOut: id === 'm-2' })),
}
const RECIPE = {
  id: 'rc-1',
  variantId: 'v-1',
  version: 4,
  publishedAt: at(4),
  lines: [1, 2].map((n) => ({
    ingredientId: 'g-1',
    ingredientName: `${INGREDIENT.name} ${String(n)}`,
    baseUnit: BaseUnit.GRAM,
    quantity: { milli: 18_500n },
  })),
}
const SESSION = {
  kind: SessionKind.BROWSER,
  createdAt: at(1),
  lastSeenAt: at(2),
  idleExpiresAt: at(3),
  absoluteExpiresAt: at(4),
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
}

/** One answer to every request the pages below send. */
async function answerAll(page: Page): Promise<void> {
  const answer = async <O extends DescMessage>(method: DescMethodUnary<DescMessage, O>, response: MessageInitShape<O>) => {
    const rpc = await holdRpc(page, method, response)
    rpc.release()
  }
  const permissions = Object.values(P).map((code) => ({ code, scope: GLOBAL }))
  const several = <T extends { id: string }>(record: T) =>
    [1, 2, 3].map((n) => ({ ...record, id: n === 1 ? record.id : `${record.id}-${String(n)}` }))
  await answer(SystemService.method.ping, { message: 'pong' })
  await answer(AuthService.method.getCurrentUser, { user: USER, permissions })
  await answer(SessionService.method.listSessions, {
    sessions: [
      { ...SESSION, id: 's-1', current: true },
      { ...SESSION, id: 's-2' },
    ],
  })
  await answer(UserService.method.listUsers, { users: several(USER) })
  await answer(UserService.method.getUser, { user: USER })
  await answer(RoleService.method.listRoles, { roles: several(ROLE) })
  await answer(RoleService.method.listRoleAssignments, {
    assignments: [
      { id: 'as-1', userId: 'u-1', roleId: 'r-1', roleName: ROLE.name, scope: AT_BRANCH, grantedAt: at(1), expiresAt: at(9) },
      { id: 'as-2', userId: 'u-1', roleId: 'r-2', roleName: 'Administrator', scope: GLOBAL, grantedAt: at(1) },
    ],
  })
  await answer(PermissionService.method.listPermissions, { permissions: Object.values(P).map((code) => ({ code })) })
  await answer(PermissionService.method.listPermissionGrants, {
    grants: [{ id: 'gr-1', userId: 'u-1', code: P.recipesManage, scope: AT_BRANCH, grantedAt: at(1), expiresAt: at(9) }],
  })
  await answer(PermissionService.method.getEffectivePermissions, {
    permissions: [
      { code: P.stockReceive, scope: AT_BRANCH, source: GrantSource.ROLE, sourceName: ROLE.name, expiresAt: at(9) },
      { code: P.recipesManage, scope: GLOBAL, source: GrantSource.DIRECT },
    ],
  })
  await answer(AuditService.method.listAuditRecords, {
    records: ['identity.user.disabled', 'identity.role.updated', 'identity.login.succeeded'].map((action, index) => ({
      id: `a-${String(index)}`,
      action,
      resourceType: 'identity.user',
      resourceId: 'u-1',
      resourceName: USER.displayName,
      actorId: 'u-2',
      actorName: USER.displayName,
      occurredAt: at(index),
    })),
  })
  await answer(ProductService.method.listProducts, {
    products: [PRODUCT, { ...PRODUCT, id: 'p-2', name: 'Máy xay G64', slug: 'may-xay-g64' }],
  })
  const photo = { width: 1200, height: 900, altText: 'Mặt trước của máy, thấy hai họng pha và khay nước', thumbnailUrl: PIXEL }
  await answer(ProductService.method.getProduct, {
    product: {
      ...PRODUCT,
      images: [
        { ...photo, id: 'im-1' },
        { ...photo, id: 'im-2' },
      ],
    },
  })
  await answer(LeadService.method.listLeads, {
    leads: LEADS.leads.map((lead, index) => ({ ...lead, note: LEAD_NOTES[index] ?? lead.note })),
  })
  await answer(BranchService.method.listBranches, {
    branches: [BRANCH, { ...BRANCH, id: 'b-2', code: 'TD', name: 'Thủ Đức', active: false }],
  })
  await answer(BranchService.method.getBranchActivity, {})
  await answer(BranchService.method.listTables, {
    tables: [
      { id: 't-1', branchId: 'b-1', code: 'SAN-THUONG-01', active: true, version: 1n },
      { id: 't-2', branchId: 'b-1', code: 'B2', active: false, version: 1n },
    ],
  })
  await answer(MenuService.method.getMenu, {
    categories: [{ id: 'c-1', name: 'Cà phê truyền thống', position: 1, active: true, version: 1n }],
    items: several(ITEM),
    modifierGroups: [GROUP],
  })
  await answer(MenuService.method.getBranchMenu, {
    menu: {
      branchId: 'b-1',
      categories: [{ categoryId: 'c-1', name: 'Cà phê truyền thống', items: [{ itemId: 'i-1', name: ITEM.name, variants: [] }] }],
    },
  })
  await answer(MenuService.method.listMenuItems, { items: several(ITEM) })
  await answer(MenuService.method.listModifierGroups, { modifierGroups: [GROUP] })
  await answer(MenuService.method.listBranchMenuItems, {
    items: [
      {
        itemId: 'i-1',
        name: ITEM.name,
        categoryName: 'Cà phê truyền thống',
        active: true,
        sizes: ITEM.variants.map(({ id, name, active, priceVnd }) => ({ variantId: id, name, active, defaultPriceVnd: priceVnd })),
      },
    ],
  })
  await answer(MenuService.method.listBranchModifierGroups, { modifierGroups: [LISTED_GROUP] })
  await answer(InventoryService.method.listIngredients, { ingredients: several(INGREDIENT) })
  await answer(InventoryService.method.listStockBalances, {
    balances: several(INGREDIENT).map(({ id, name, baseUnit }, index) => ({
      ingredientId: id,
      ingredientName: name,
      baseUnit,
      quantity: { milli: BigInt(index - 1) * 123_450_500n },
      negative: index === 0,
    })),
  })
  await answer(InventoryService.method.listStockMovements, {
    movements: [
      {
        id: 'mv-1',
        ingredientId: 'g-1',
        type: StockMovementType.RECEIPT,
        quantity: { milli: 60_000_000n },
        balanceAfter: { milli: 123_450_500n },
        enteredQuantity: { milli: 60_000n },
        enteredUnit: EnteredUnit.KILOGRAM,
        unitCost: { microVnd: 250_000_000n },
        reference: 'HĐ 0012345 ngày 20/12/2026',
        occurredAt: at(1),
      },
      {
        id: 'mv-2',
        ingredientId: 'g-1',
        type: StockMovementType.SALE_CONSUMPTION,
        quantity: { milli: -18_500n },
        balanceAfter: { milli: 123_432_000n },
        sourceId: 'o-1',
        occurredAt: at(2),
      },
    ],
  })
  await answer(RecipeService.method.getRecipe, { recipe: RECIPE })
  await answer(RecipeService.method.getRecipeHistory, { versions: [RECIPE], effective: RECIPE })
  await answer(RecipeService.method.getBranchRecipe, {})
  await answer(ReportService.method.getDailyFigures, FIGURES)
  await answer(OperationalAuditService.method.listOperationalAudit, {
    records: ['operations.branch_menu.modifier_sold_out_set', 'operations.stock.received'].map((action, index) => ({
      id: `oa-${String(index)}`,
      action,
      occurredAt: at(index),
      resourceType: 'operations.ingredient',
      resourceId: 'g-1',
      branchId: 'b-1',
      actorId: 'u-1',
      actorName: USER.displayName,
      outcome: 'succeeded',
      note: 'Giao thiếu hai bao, nhà cung cấp hẹn giao bù vào sáng thứ hai tuần sau.',
    })),
    names: { 'g-1': INGREDIENT.name },
  })
}

/** Every staff page with a table: its address, and the name of each table on it. */
export const TABLE_PAGES: readonly { readonly path: string; readonly tables: readonly string[] }[] = [
  { path: '/sessions', tables: ['Phiên đăng nhập'] },
  { path: '/admin/users', tables: ['Người dùng'] },
  { path: '/admin/users/u-1?tab=access', tables: ['Vai trò được gán', 'Quyền cấp trực tiếp'] },
  { path: '/admin/users/u-1?tab=effective', tables: ['Quyền hiệu lực'] },
  { path: '/admin/products', tables: ['Sản phẩm'] },
  { path: '/admin/roles', tables: ['Vai trò'] },
  { path: '/admin/audit', tables: ['Nhật ký kiểm tra'] },
  { path: '/admin/leads', tables: ['Khách để lại số'] },
  { path: '/operations/branches', tables: ['Chi nhánh'] },
  { path: '/operations/branches/Q1-NTMK', tables: ['Thực đơn tại chi nhánh', 'Bàn của chi nhánh'] },
  { path: '/operations/branches/Q1-NTMK/menu', tables: ['Món đang bán tại chi nhánh', 'Tùy chọn tại chi nhánh'] },
  { path: '/operations/menu', tables: ['Cà phê truyền thống', 'Nhóm tùy chọn'] },
  { path: '/operations/ingredients', tables: ['Nguyên liệu'] },
  { path: '/operations/recipes', tables: ['Công thức theo cỡ món', 'Công thức theo tùy chọn'] },
  { path: '/operations/recipes/v-1', tables: ['Phiên bản hiện hành'] },
  { path: '/operations/stock?branch=Q1-NTMK', tables: ['Tồn kho hiện tại', 'Lịch sử kho'] },
  { path: '/operations/figures', tables: [] },
  { path: '/operations/audit', tables: ['Nhật ký vận hành'] },
]

/** A page signed in to the built staff application. A request to anywhere else fails the test. */
export const test = base.extend({
  page: async ({ page, baseURL }, use) => {
    const elsewhere = await serveBuild(page, BUILD, 'index.csr.html', baseURL ?? '')
    await page.clock.setFixedTime(new Date('2026-12-20T03:15:00Z'))
    await answerAll(page)
    await use(page)
    expect(elsewhere, 'the application asks nobody else for anything').toEqual([])
  },
})

/** Opens a staff page and waits for its data. */
export async function openStaff(page: Page, path: string, width: number, height = 844): Promise<void> {
  await page.setViewportSize({ width, height })
  await page.goto(path)
  await expect(page.locator('#main').getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.locator('#main .vs-skeleton, #main vs-loading-state')).toHaveCount(0)
  await page.evaluate(() => document.fonts.ready)
}
