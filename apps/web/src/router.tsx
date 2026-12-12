import type { Transport } from '@connectrpc/connect'
import type { QueryClient } from '@tanstack/react-query'
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  type Router,
  type RouterHistory,
} from '@tanstack/react-router'
import type { ComponentType } from 'react'
import { z } from 'zod'
import { RequirePermission } from './auth/require-permission'
import { AppShell } from './components/app-shell'
import { LoadingState } from './components/states'
import { P, type PermissionCode } from './lib/permissions'
import { NotFoundPage } from './pages/not-found-page'
import { ActivatePage } from './pages/public/activate-page'
import { ForgotPasswordPage } from './pages/public/forgot-password-page'
import { LoginPage } from './pages/public/login-page'
import { ResetPasswordPage } from './pages/public/reset-password-page'

// Authenticated pages load on demand, so the sign-in page does not ship the
// administration screens.
const DashboardPage = lazyRouteComponent(() => import('./pages/dashboard-page'), 'DashboardPage')
const ProfilePage = lazyRouteComponent(() => import('./pages/profile-page'), 'ProfilePage')
const SessionsPage = lazyRouteComponent(() => import('./pages/sessions-page'), 'SessionsPage')
const UsersListPage = lazyRouteComponent(() => import('./pages/admin/users-list-page'), 'UsersListPage')
const UserCreatePage = lazyRouteComponent(() => import('./pages/admin/user-create-page'), 'UserCreatePage')
const UserDetailPage = lazyRouteComponent(() => import('./pages/admin/user-detail-page'), 'UserDetailPage')
const RolesListPage = lazyRouteComponent(() => import('./pages/admin/roles-list-page'), 'RolesListPage')
const RoleCreatePage = lazyRouteComponent(() => import('./pages/admin/role-editor-page'), 'RoleCreatePage')
const RoleEditPage = lazyRouteComponent(() => import('./pages/admin/role-editor-page'), 'RoleEditPage')
const AuditPage = lazyRouteComponent(() => import('./pages/admin/audit-page'), 'AuditPage')

export interface RouterContext {
  queryClient: QueryClient
  transport: Transport
}

/** Wraps a page so it shows the permission-denied state without the permission (UX only). */
function gated(code: PermissionCode, Page: ComponentType) {
  return function GatedPage() {
    return (
      <RequirePermission code={code}>
        <Page />
      </RequirePermission>
    )
  }
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
  notFoundComponent: NotFoundPage,
})

// Public routes.
const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'login',
  validateSearch: z.object({ redirect: z.string().optional(), expired: z.boolean().optional() }),
  component: LoginPage,
})
const forgotPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'forgot-password',
  component: ForgotPasswordPage,
})
const tokenSearch = z.object({ token: z.string().optional() })
const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'reset-password',
  validateSearch: tokenSearch,
  component: ResetPasswordPage,
})
const activateRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'activate',
  validateSearch: tokenSearch,
  component: ActivatePage,
})

// Authenticated routes render inside the shell, which loads the current user first.
const appRoute = createRoute({ getParentRoute: () => rootRoute, id: '_app', component: AppShell })

const dashboardRoute = createRoute({ getParentRoute: () => appRoute, path: '/', component: DashboardPage })
const profileRoute = createRoute({ getParentRoute: () => appRoute, path: 'profile', component: ProfilePage })
const sessionsRoute = createRoute({ getParentRoute: () => appRoute, path: 'sessions', component: SessionsPage })

const usersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/users',
  validateSearch: z.object({
    q: z.string().optional(),
    status: z.enum(['pending', 'active', 'disabled']).optional(),
  }),
  component: gated(P.usersRead, UsersListPage),
})
const userCreateRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/users/new',
  component: gated(P.usersCreate, UserCreatePage),
})
const userDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/users/$userId',
  validateSearch: z.object({
    created: z.boolean().optional(),
    tab: z.enum(['profile', 'access', 'effective']).optional(),
  }),
  component: gated(P.usersRead, UserDetailPage),
})
const rolesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/roles',
  component: gated(P.rolesRead, RolesListPage),
})
const roleCreateRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/roles/new',
  component: gated(P.rolesCreate, RoleCreatePage),
})
const roleEditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/roles/$roleId',
  component: gated(P.rolesRead, RoleEditPage),
})
const auditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/audit',
  validateSearch: z.object({ resourceId: z.string().optional() }),
  component: gated(P.auditRead, AuditPage),
})

export const routeTree = rootRoute.addChildren([
  loginRoute,
  forgotPasswordRoute,
  resetPasswordRoute,
  activateRoute,
  appRoute.addChildren([
    dashboardRoute,
    profileRoute,
    sessionsRoute,
    usersRoute,
    userCreateRoute,
    userDetailRoute,
    rolesRoute,
    roleCreateRoute,
    roleEditRoute,
    auditRoute,
  ]),
])

export type AppRouter = Router<typeof routeTree>

export function createAppRouter({ history, ...context }: RouterContext & { history?: RouterHistory }): AppRouter {
  return createRouter({
    routeTree,
    context,
    history,
    defaultPreload: 'intent',
    defaultPendingComponent: () => <LoadingState />,
    scrollRestoration: true,
  })
}

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter
  }
}
