import { Link, useRouterState } from '@tanstack/react-router'
import { type BreadcrumbItem, Breadcrumbs } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'

/** Breadcrumb trail derived from the current path; details pages show their section. */
export function RouteBreadcrumbs() {
  const { t } = useTranslation()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const home: BreadcrumbItem = {
    label: t('ui.shell.home'),
    link: (className) => (
      <Link to="/dashboard" className={className}>
        {t('ui.shell.home')}
      </Link>
    ),
  }
  const section = (to: '/admin/users' | '/admin/roles' | '/admin/products', label: string): BreadcrumbItem => ({
    label,
    link: (className) => (
      <Link to={to} className={className}>
        {label}
      </Link>
    ),
  })

  let items: BreadcrumbItem[]
  if (pathname === '/dashboard') items = [{ label: t('nav.dashboard') }]
  else if (pathname === '/profile') items = [home, { label: t('nav.profile') }]
  else if (pathname === '/sessions') items = [home, { label: t('nav.sessions') }]
  else if (pathname === '/admin/users') items = [home, { label: t('nav.users') }]
  else if (pathname === '/admin/users/new') items = [home, section('/admin/users', t('nav.users')), { label: t('users.create.title') }]
  else if (pathname.startsWith('/admin/users/'))
    items = [home, section('/admin/users', t('nav.users')), { label: t('users.detail.title') }]
  else if (pathname === '/admin/roles') items = [home, { label: t('nav.roles') }]
  else if (pathname === '/admin/roles/new') items = [home, section('/admin/roles', t('nav.roles')), { label: t('roles.editor.createTitle') }]
  else if (pathname.startsWith('/admin/roles/')) items = [home, section('/admin/roles', t('nav.roles')), { label: t('ui.roles.matrix') }]
  else if (pathname === '/admin/audit') items = [home, { label: t('nav.audit') }]
  else if (pathname === '/admin/products') items = [home, { label: t('catalog.nav.products') }]
  else if (pathname === '/admin/products/new')
    items = [home, section('/admin/products', t('catalog.nav.products')), { label: t('catalog.create.title') }]
  else if (pathname.startsWith('/admin/products/'))
    items = [home, section('/admin/products', t('catalog.nav.products')), { label: t('catalog.editor.tabDetails') }]
  else if (pathname === '/admin/site') items = [home, { label: t('catalog.nav.site') }]
  else items = [home]

  return <Breadcrumbs label={t('ui.shell.breadcrumb')} items={items} />
}
