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
import { SiteLayout } from './pages/site/site-layout'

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
const ProductsListPage = lazyRouteComponent(() => import('./pages/catalog/products-list-page'), 'ProductsListPage')
const ProductCreatePage = lazyRouteComponent(() => import('./pages/catalog/product-create-page'), 'ProductCreatePage')
const ProductEditPage = lazyRouteComponent(() => import('./pages/catalog/product-edit-page'), 'ProductEditPage')
const SiteContactPage = lazyRouteComponent(() => import('./pages/catalog/site-contact-page'), 'SiteContactPage')

// Public website pages.
const HomePage = lazyRouteComponent(() => import('./pages/site/home-page'), 'HomePage')
const ProductsPage = lazyRouteComponent(() => import('./pages/site/products-page'), 'ProductsPage')
const ProductPage = lazyRouteComponent(() => import('./pages/site/product-page'), 'ProductPage')
const ContactPage = lazyRouteComponent(() => import('./pages/site/contact-page'), 'ContactPage')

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

// The public website: no session needed, published products only.
const siteRoute = createRoute({ getParentRoute: () => rootRoute, id: '_site', component: SiteLayout })
const homeRoute = createRoute({ getParentRoute: () => siteRoute, path: '/', component: HomePage })
const categorySearch = z.enum(['espresso_machine', 'grinder', 'brewer', 'water_treatment', 'accessory', 'spare_part']).optional().catch(undefined)
const catalogRoute = createRoute({
  getParentRoute: () => siteRoute,
  path: 'products',
  validateSearch: z.object({
    q: z.string().max(100).optional().catch(undefined),
    category: categorySearch,
    condition: z.enum(['new', 'refurbished', 'used']).optional().catch(undefined),
  }),
  component: ProductsPage,
})
const productRoute = createRoute({ getParentRoute: () => siteRoute, path: 'products/$slug', component: ProductPage })
const contactRoute = createRoute({ getParentRoute: () => siteRoute, path: 'contact', component: ContactPage })

// Authenticated routes render inside the shell, which loads the current user first.
const appRoute = createRoute({ getParentRoute: () => rootRoute, id: '_app', component: AppShell })

const dashboardRoute = createRoute({ getParentRoute: () => appRoute, path: 'dashboard', component: DashboardPage })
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

const productsAdminRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/products',
  validateSearch: z.object({
    q: z.string().max(100).optional().catch(undefined),
    status: z.enum(['draft', 'published', 'archived']).optional().catch(undefined),
    category: categorySearch,
  }),
  component: gated(P.productsRead, ProductsListPage),
})
const productCreateRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/products/new',
  component: gated(P.productsCreate, ProductCreatePage),
})
const productEditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/products/$productId',
  validateSearch: z.object({
    created: z.boolean().optional(),
    tab: z.enum(['details', 'photos', 'preview']).optional(),
  }),
  component: gated(P.productsRead, ProductEditPage),
})
const siteContactRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/site',
  component: gated(P.siteUpdate, SiteContactPage),
})

export const routeTree = rootRoute.addChildren([
  loginRoute,
  forgotPasswordRoute,
  resetPasswordRoute,
  activateRoute,
  siteRoute.addChildren([homeRoute, catalogRoute, productRoute, contactRoute]),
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
    productsAdminRoute,
    productCreateRoute,
    productEditRoute,
    siteContactRoute,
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
