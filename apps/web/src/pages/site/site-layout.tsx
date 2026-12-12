import { useQuery } from '@connectrpc/connect-query'
import { Link, Outlet } from '@tanstack/react-router'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { buttonClasses, ThemeToggle } from '@vietstar/ui'
import { LogIn } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LanguageSwitcher } from '../../components/language-switcher'
import { STAFF_HOME } from '../../lib/public-paths'

const NAV = [
  { to: '/', label: 'site.nav.home', exact: true },
  { to: '/products', label: 'site.nav.products', exact: false },
  { to: '/contact', label: 'site.nav.contact', exact: false },
] as const

/** Five minutes: contact details change rarely. */
export const SITE_CONTACT_STALE_MS = 5 * 60_000

/** Public website frame: brand, navigation, language and theme, and a footer with the contact details. */
export function SiteLayout() {
  const { t } = useTranslation()
  return (
    <div className="flex min-h-svh flex-col bg-background">
      <a
        href="#main"
        className="sr-only z-50 rounded-sm bg-surface px-3 py-2 text-label-lg text-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:outline-2 focus:outline-ring"
      >
        {t('nav.skipToContent')}
      </a>
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-1 px-4 py-2 sm:h-14 sm:flex-nowrap sm:py-0">
          <Link to="/" className="flex shrink-0 items-center gap-2.5 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            <SiteMark />
          </Link>
          <div className="ml-auto flex items-center gap-1 sm:order-last">
            <LanguageSwitcher />
            <ThemeToggle labels={{ toLight: t('ui.theme.toLight'), toDark: t('ui.theme.toDark') }} />
            <Link to={STAFF_HOME} className={buttonClasses('ghost', 'sm')}>
              <LogIn aria-hidden />
              <span className="hidden md:inline">{t('site.nav.staff')}</span>
              <span className="sr-only md:hidden">{t('site.nav.staff')}</span>
            </Link>
          </div>
          <nav aria-label={t('site.nav.label')} className="-mx-1 w-full overflow-x-auto sm:mx-0 sm:w-auto">
            <ul className="flex h-10 items-stretch gap-1 sm:h-14">
              {NAV.map(({ to, label, exact }) => (
                <li key={to} className="flex">
                  <Link
                    to={to}
                    activeOptions={{ exact, includeSearch: false }}
                    className="-mb-px inline-flex items-center border-b-2 border-transparent px-2 text-label-lg text-muted transition-colors duration-100 ease-out hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring data-[status=active]:border-primary data-[status=active]:text-foreground"
                  >
                    {t(label)}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 focus:outline-none">
        <Outlet />
      </main>
      <SiteFooter />
    </div>
  )
}

function SiteMark() {
  const { t } = useTranslation()
  return (
    <>
      <span
        aria-hidden
        className="flex size-8 shrink-0 items-center justify-center rounded-sm bg-primary font-mono text-label-lg text-on-primary dark:bg-sidebar-active dark:text-sidebar-on-active"
      >
        V
      </span>
      <span className="leading-tight">
        <span className="block text-headline-sm text-foreground">{t('site.brand')}</span>
        <span className="block text-label-sm text-muted uppercase">{t('site.tagline')}</span>
      </span>
    </>
  )
}

function SiteFooter() {
  const { t } = useTranslation()
  const contact = useQuery(PublicCatalogService.method.getSiteContact, {}, { staleTime: SITE_CONTACT_STALE_MS }).data?.contact
  const [year] = useState(() => new Date().getFullYear())
  const lines = [contact?.companyName, contact?.phone, contact?.email].filter(Boolean)
  return (
    <footer className="border-t border-border bg-surface">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-5 text-body-sm text-muted">
        <p>{t('site.footer.rights', { year })}</p>
        {lines.length > 0 && <p className="tabular-nums">{lines.join(' · ')}</p>}
        <Link to="/contact" className="text-primary underline-offset-2 hover:underline">
          {t('site.nav.contact')}
        </Link>
      </div>
    </footer>
  )
}
