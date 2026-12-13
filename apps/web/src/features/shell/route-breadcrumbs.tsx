import { Link, useRouterState } from '@tanstack/react-router'
import { type BreadcrumbItem, Breadcrumbs } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { breadcrumbTrail } from './navigation'

/** Breadcrumb trail derived from the current path; details pages show their section. */
export function RouteBreadcrumbs() {
  const { t } = useTranslation()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const items: BreadcrumbItem[] = breadcrumbTrail(pathname).map(({ label, to }) => {
    const text = t(label)
    return to
      ? {
          label: text,
          link: (className) => (
            <Link to={to} className={className}>
              {text}
            </Link>
          ),
        }
      : { label: text }
  })
  return <Breadcrumbs label={t('ui.shell.breadcrumb')} items={items} />
}
