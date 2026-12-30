import type { Routes } from '@angular/router'
import { SITE_ROUTES } from './features/site/site.routes'

export const routes: Routes = [
  ...SITE_ROUTES,
  { path: 'login', title: 'Đăng nhập', loadComponent: () => import('./features/auth').then((m) => m.LoginPage) },
  // Every other address, the page that is not found included.
  { path: '', loadChildren: () => import('./staff.routes').then((m) => m.STAFF_ROUTES) },
]
