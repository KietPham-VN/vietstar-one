import { Link, useRouterState } from '@tanstack/react-router'
import { type BreadcrumbItem, Breadcrumbs } from '@vietstar/ui'
import { breadcrumbTrail } from './navigation'

/** Breadcrumb trail derived from the current path; details pages show their section. */
export function RouteBreadcrumbs() {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const items: BreadcrumbItem[] = breadcrumbTrail(pathname).map(({ label, to }) => {
    return to
      ? {
          label,
          link: (className) => (
            <Link to={to} className={className}>
              {label}
            </Link>
          ),
        }
      : { label }
  })
  return <Breadcrumbs label="Đường dẫn" items={items} />
}
