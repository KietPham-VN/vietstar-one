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
import { RequirePermission } from './auth/require-permission'
import { RouteError } from './components/route-error'
import { LoadingState } from './components/states'
import { P, type PermissionCode } from './lib/permissions'
import { PRODUCT_EDITOR_TABS } from './features/catalog/admin/search'
import { USER_DETAIL_TABS, USER_STATUS_FILTER_KEYS } from './features/identity/users/search'
import { CATEGORY_KEYS, CONDITION_KEYS, STATUS_KEYS } from './lib/catalog-codes'
import { definedOnly, optionalBoolean, optionalEnum, optionalString } from './lib/search-params'
import { NotFoundPage } from './pages/not-found-page'
import { SiteLayout } from './pages/site/site-layout'

// Only the public website frame is part of the entry chunk. The sign-in pages,
// the authenticated shell and every staff page load on demand, so visitors of
// the website never download the administration screens.
const AppShell = lazyRouteComponent(() => import('./features/shell/app-shell'), 'AppShell')
const LoginPage = lazyRouteComponent(() => import('./pages/public/login-page'), 'LoginPage')
const ForgotPasswordPage = lazyRouteComponent(() => import('./pages/public/forgot-password-page'), 'ForgotPasswordPage')
const ResetPasswordPage = lazyRouteComponent(() => import('./pages/public/reset-password-page'), 'ResetPasswordPage')
const ActivatePage = lazyRouteComponent(() => import('./pages/public/activate-page'), 'ActivatePage')
const DashboardPage = lazyRouteComponent(() => import('./pages/dashboard-page'), 'DashboardPage')
const ProfilePage = lazyRouteComponent(() => import('./pages/profile-page'), 'ProfilePage')
const SessionsPage = lazyRouteComponent(() => import('./pages/sessions-page'), 'SessionsPage')
const UsersListPage = lazyRouteComponent(() => import('./features/identity/users/users-list-page'), 'UsersListPage')
const UserCreatePage = lazyRouteComponent(() => import('./features/identity/users/user-create-page'), 'UserCreatePage')
const UserDetailPage = lazyRouteComponent(() => import('./features/identity/users/detail/user-detail-page'), 'UserDetailPage')
const RolesListPage = lazyRouteComponent(() => import('./features/identity/roles/roles-list-page'), 'RolesListPage')
const RoleCreatePage = lazyRouteComponent(() => import('./features/identity/roles/role-editor-page'), 'RoleCreatePage')
const RoleEditPage = lazyRouteComponent(() => import('./features/identity/roles/role-editor-page'), 'RoleEditPage')
const AuditPage = lazyRouteComponent(() => import('./pages/admin/audit-page'), 'AuditPage')
const ProductsListPage = lazyRouteComponent(() => import('./features/catalog/admin/products-list-page'), 'ProductsListPage')
const ProductCreatePage = lazyRouteComponent(() => import('./features/catalog/admin/product-create-page'), 'ProductCreatePage')
const ProductEditPage = lazyRouteComponent(() => import('./features/catalog/admin/product-edit-page'), 'ProductEditPage')
const SiteContactPage = lazyRouteComponent(() => import('./features/catalog/admin/site-contact-page'), 'SiteContactPage')

// Public website pages.
const HomePage = lazyRouteComponent(() => import('./pages/site/home-page'), 'HomePage')
const ProductsPage = lazyRouteComponent(() => import('./pages/site/products-page'), 'ProductsPage')
const ProductPage = lazyRouteComponent(() => import('./pages/site/product-page'), 'ProductPage')
const ContactPage = lazyRouteComponent(() => import('./pages/site/contact-page'), 'ContactPage')

export interface RouterContext {
  queryClient: QueryClient
  transport: Transport
}

/**
 * Route options for a page that needs a permission: the page shows the
 * permission-denied state without it (UX only), and `staticData.permission`
 * lets the sign-in flow avoid returning a user to a page they cannot use.
 */
function gated(code: PermissionCode, Page: ComponentType) {
  return {
    staticData: { permission: code },
    component: function GatedPage() {
      return (
        <RequirePermission code={code}>
          <Page />
        </RequirePermission>
      )
    },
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
  validateSearch: (search: Record<string, unknown>) =>
    definedOnly({ redirect: optionalString(search.redirect), expired: optionalBoolean(search.expired) }),
  component: LoginPage,
})
const forgotPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'forgot-password',
  component: ForgotPasswordPage,
})
const tokenSearch = (search: Record<string, unknown>) => definedOnly({ token: optionalString(search.token) })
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
const catalogRoute = createRoute({
  getParentRoute: () => siteRoute,
  path: 'products',
  validateSearch: (search: Record<string, unknown>) =>
    definedOnly({
      q: optionalString(search.q, 100),
      category: optionalEnum(CATEGORY_KEYS, search.category),
      condition: optionalEnum(CONDITION_KEYS, search.condition),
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
  validateSearch: (search: Record<string, unknown>) =>
    definedOnly({ q: optionalString(search.q), status: optionalEnum(USER_STATUS_FILTER_KEYS, search.status) }),
  ...gated(P.usersRead, UsersListPage),
})
const userCreateRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/users/new',
  ...gated(P.usersCreate, UserCreatePage),
})
const userDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/users/$userId',
  validateSearch: (search: Record<string, unknown>) =>
    definedOnly({ created: optionalBoolean(search.created), tab: optionalEnum(USER_DETAIL_TABS, search.tab) }),
  ...gated(P.usersRead, UserDetailPage),
})
const rolesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/roles',
  ...gated(P.rolesRead, RolesListPage),
})
const roleCreateRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/roles/new',
  ...gated(P.rolesCreate, RoleCreatePage),
})
const roleEditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/roles/$roleId',
  ...gated(P.rolesRead, RoleEditPage),
})
const auditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/audit',
  validateSearch: (search: Record<string, unknown>) => definedOnly({ resourceId: optionalString(search.resourceId) }),
  ...gated(P.auditRead, AuditPage),
})

const productsAdminRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/products',
  validateSearch: (search: Record<string, unknown>) =>
    definedOnly({
      q: optionalString(search.q, 100),
      status: optionalEnum(STATUS_KEYS, search.status),
      category: optionalEnum(CATEGORY_KEYS, search.category),
    }),
  ...gated(P.productsRead, ProductsListPage),
})
const productCreateRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/products/new',
  ...gated(P.productsCreate, ProductCreatePage),
})
const productEditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/products/$productId',
  validateSearch: (search: Record<string, unknown>) =>
    definedOnly({ created: optionalBoolean(search.created), tab: optionalEnum(PRODUCT_EDITOR_TABS, search.tab) }),
  ...gated(P.productsRead, ProductEditPage),
})
const siteContactRoute = createRoute({
  getParentRoute: () => appRoute,
  path: 'admin/site',
  ...gated(P.siteUpdate, SiteContactPage),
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
    defaultErrorComponent: RouteError,
    scrollRestoration: true,
  })
}

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter
  }
  interface StaticDataRouteOption {
    /** The permission a page needs; see `gated`. */
    permission?: PermissionCode
  }
}
