import type { Routes } from '@angular/router'
import { SITE_ROUTES } from './features/site/site.routes'

export const routes: Routes = [
  ...SITE_ROUTES,
  { path: 'login', title: 'Đăng nhập', loadComponent: () => import('./features/auth').then((m) => m.LoginPage) },
  { path: '', loadChildren: () => import('./staff.routes').then((m) => m.STAFF_ROUTES) },
  { path: '**', title: 'Không tìm thấy trang', loadComponent: () => import('./features/errors').then((m) => m.NotFoundPage) },
]
