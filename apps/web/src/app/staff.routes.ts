import type { Route, Routes } from '@angular/router'
import { confirmLeaving } from './core/forms/unsaved-changes'
import { staffPermissions } from './core/routing/staff-routes'
import { requirePermission, requireSession, requireSessionInStaffArea, unknownAddress } from './core/session/session-guards'
import { provideZorro } from './core/ui-config/zorro'
import { AppShell, DashboardPage, DeniedPage, UnknownPage } from './features/shell'

/**
 * A staff page, with its permissions from the staff route table (checked by its guard) and its title. `parent` is the
 * path of the group it sits in ('' for the shell, 'pos' for the POS frame). Unsaved changes are asked about when it is
 * left.
 */
function staff(path: string, title: string, loadComponent: NonNullable<Route['loadComponent']>, parent = ''): Route {
  const permissions = staffPermissions(parent && path ? `${parent}/${path}` : parent || path)
  const page = { path, title, loadComponent, canDeactivate: [confirmLeaving] }
  return permissions.length > 0 ? { ...page, canMatch: [requirePermission], data: { permissions } } : page
}

const NOT_FOUND = 'Không tìm thấy trang'

const operations = () => import('./features/operations')
const pos = () => import('./features/pos')

/**
 * The staff application, loaded lazily so the public website never downloads
 * the shell or NG-ZORRO (its locale, icons and defaults are provided here).
 * Its guard confirms the session first; a page whose permission the user
 * lacks falls through to the permission-denied page at the same address. The
 * page that is not found comes last, here rather than in app.routes.ts, whose
 * code every visitor of the website downloads.
 */
export const STAFF_ROUTES: Routes = [
  // The POS frame: no sidebar, the POS scale (DESIGN.md "POS screens"). Before the shell, whose catch-all would match.
  {
    path: 'pos',
    providers: [provideZorro()],
    canMatch: [requireSession],
    loadComponent: () => pos().then((m) => m.PosFrame),
    children: [
      staff('', 'Bán hàng', () => pos().then((m) => m.PosHomePage), 'pos'),
      staff(':branch', 'Bán hàng', () => pos().then((m) => m.PosCounterPage), 'pos'),
      staff(':branch/orders', 'Lịch sử đơn', () => pos().then((m) => m.OrderHistoryPage), 'pos'),
      staff(':branch/preparation', 'Pha chế', () => pos().then((m) => m.PreparationPage), 'pos'),
      // Without this, a refused child leaves the frame matched with an empty outlet instead of falling through.
      { path: '**', title: 'Không có quyền truy cập', component: DeniedPage },
    ],
  },
  // What people type or keep for the staff application as a whole.
  { path: 'admin', pathMatch: 'full', redirectTo: '/dashboard' },
  { path: 'operations', pathMatch: 'full', redirectTo: '/dashboard' },
  {
    path: '',
    providers: [provideZorro()],
    canMatch: [requireSessionInStaffArea],
    component: AppShell,
    children: [
      { path: 'dashboard', title: 'Tổng quan', component: DashboardPage },
      staff('profile', 'Hồ sơ của tôi', () => import('./features/identity').then((m) => m.ProfilePage)),
      staff('sessions', 'Phiên đăng nhập', () => import('./features/identity').then((m) => m.SessionsPage)),
      staff('admin/users', 'Người dùng', () => import('./features/identity').then((m) => m.UsersPage)),
      staff('admin/users/new', 'Thêm người dùng', () => import('./features/identity').then((m) => m.UserCreatePage)),
      // Refused above, each `new` must not fall through to the detail route as a record id.
      { path: 'admin/users/new', title: 'Không có quyền truy cập', component: DeniedPage },
      staff('admin/users/:userId', 'Chi tiết người dùng', () => import('./features/identity').then((m) => m.UserDetailPage)),
      staff('admin/roles', 'Vai trò & phân quyền', () => import('./features/identity').then((m) => m.RolesPage)),
      staff('admin/roles/new', 'Thêm vai trò', () => import('./features/identity').then((m) => m.RoleEditorPage)),
      { path: 'admin/roles/new', title: 'Không có quyền truy cập', component: DeniedPage },
      staff('admin/roles/:roleId', 'Ma trận phân quyền', () => import('./features/identity').then((m) => m.RoleEditorPage)),
      staff('admin/audit', 'Nhật ký kiểm tra', () => import('./features/identity').then((m) => m.AuditPage)),
      staff('admin/products', 'Sản phẩm', () => import('./features/catalog').then((m) => m.ProductsAdminPage)),
      staff('admin/products/new', 'Thêm sản phẩm', () => import('./features/catalog').then((m) => m.ProductCreatePage)),
      { path: 'admin/products/new', title: 'Không có quyền truy cập', component: DeniedPage },
      staff('admin/products/:productId', 'Sản phẩm', () => import('./features/catalog').then((m) => m.ProductEditPage)),
      staff('admin/site', 'Thông tin liên hệ', () => import('./features/catalog').then((m) => m.SiteContactPage)),
      staff('admin/leads', 'Khách để lại số', () => import('./features/catalog').then((m) => m.LeadsPage)),
      staff('operations/branches', 'Chi nhánh', () => operations().then((m) => m.BranchesPage)),
      staff('operations/branches/new', 'Thêm chi nhánh', () => operations().then((m) => m.BranchCreatePage)),
      { path: 'operations/branches/new', title: 'Không có quyền truy cập', component: DeniedPage },
      staff('operations/branches/:code', 'Chi nhánh', () => operations().then((m) => m.BranchDetailPage)),
      staff('operations/branches/:code/menu', 'Thực đơn chi nhánh', () => operations().then((m) => m.BranchMenuPage)),
      staff('operations/menu', 'Thực đơn', () => operations().then((m) => m.MenuPage)),
      staff('operations/menu/items/new', 'Thêm món', () => operations().then((m) => m.MenuItemCreatePage)),
      { path: 'operations/menu/items/new', title: 'Không có quyền truy cập', component: DeniedPage },
      staff('operations/menu/items/:itemId', 'Món', () => operations().then((m) => m.MenuItemEditPage)),
      staff('operations/menu/modifier-groups/new', 'Thêm nhóm tùy chọn', () => operations().then((m) => m.ModifierGroupPage)),
      { path: 'operations/menu/modifier-groups/new', title: 'Không có quyền truy cập', component: DeniedPage },
      staff('operations/menu/modifier-groups/:groupId', 'Nhóm tùy chọn', () => operations().then((m) => m.ModifierGroupPage)),
      staff('operations/ingredients', 'Nguyên liệu', () => operations().then((m) => m.IngredientsPage)),
      staff('operations/recipes', 'Công thức', () => operations().then((m) => m.RecipesPage)),
      staff('operations/recipes/modifiers/:modifierId', 'Công thức', () => operations().then((m) => m.RecipeEditorPage)),
      staff('operations/recipes/:variantId', 'Công thức', () => operations().then((m) => m.RecipeEditorPage)),
      staff('operations/stock', 'Tồn kho', () => operations().then((m) => m.StockPage)),
      staff('operations/stock/coffee-batch', 'Ghi mẻ pha cà phê', () => operations().then((m) => m.CoffeeBatchPage)),
      staff('operations/stock/receive', 'Nhập kho', () => operations().then((m) => m.StockReceivePage)),
      staff('operations/figures', 'Doanh thu trong ngày', () => operations().then((m) => m.FiguresPage)),
      staff('operations/audit', 'Nhật ký vận hành', () => operations().then((m) => m.OperationalAuditPage)),
      { path: '**', title: NOT_FOUND, canMatch: [unknownAddress], component: UnknownPage },
      { path: '**', title: 'Không có quyền truy cập', component: DeniedPage },
    ],
  },
  {
    path: '',
    loadComponent: () => import('./features/site/site-layout').then((m) => m.SiteLayout),
    children: [{ path: '**', title: NOT_FOUND, loadComponent: () => import('./features/errors').then((m) => m.NotFoundPage) }],
  },
]
