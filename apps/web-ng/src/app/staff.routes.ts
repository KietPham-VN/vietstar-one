import type { Route, Routes } from '@angular/router'
import { staffPermission } from './core/routing/staff-routes'
import { provideZorro } from './core/ui-config/zorro'
import { AppShell, DashboardPage } from './features/shell'

/** A staff page below the shell, with its permission from the staff route table and its title. */
function staff(path: string, title: string, loadComponent: NonNullable<Route['loadComponent']>): Route {
  const permission = staffPermission(path)
  return { path, title, loadComponent, data: permission ? { permission } : {} }
}

/**
 * The staff application, loaded lazily so the public website never downloads
 * the shell or NG-ZORRO (its locale, icons and defaults are provided here).
 */
export const STAFF_ROUTES: Routes = [
  {
    path: '',
    providers: [provideZorro()],
    component: AppShell,
    children: [
      { path: 'dashboard', title: 'Tổng quan', component: DashboardPage, data: {} },
      staff('profile', 'Hồ sơ của tôi', () => import('./features/identity').then((m) => m.ProfilePage)),
      staff('sessions', 'Phiên đăng nhập', () => import('./features/identity').then((m) => m.SessionsPage)),
      staff('admin/users', 'Người dùng', () => import('./features/identity').then((m) => m.UsersPage)),
      staff('admin/users/new', 'Thêm người dùng', () => import('./features/identity').then((m) => m.UserCreatePage)),
      staff('admin/users/:userId', 'Chi tiết người dùng', () => import('./features/identity').then((m) => m.UserDetailPage)),
      staff('admin/roles', 'Vai trò & phân quyền', () => import('./features/identity').then((m) => m.RolesPage)),
      staff('admin/roles/new', 'Thêm vai trò', () => import('./features/identity').then((m) => m.RoleEditorPage)),
      staff('admin/roles/:roleId', 'Ma trận phân quyền', () => import('./features/identity').then((m) => m.RoleEditorPage)),
      staff('admin/audit', 'Nhật ký kiểm tra', () => import('./features/identity').then((m) => m.AuditPage)),
      staff('admin/products', 'Sản phẩm', () => import('./features/catalog').then((m) => m.ProductsAdminPage)),
      staff('admin/products/new', 'Thêm sản phẩm', () => import('./features/catalog').then((m) => m.ProductCreatePage)),
      staff('admin/products/:productId', 'Sản phẩm', () => import('./features/catalog').then((m) => m.ProductEditPage)),
      staff('admin/site', 'Thông tin liên hệ', () => import('./features/catalog').then((m) => m.SiteContactPage)),
    ],
  },
]
