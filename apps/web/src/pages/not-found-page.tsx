import type { JSX } from 'react'
import { Link } from '@tanstack/react-router'
import { buttonClasses, EmptyState } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'

export function NotFoundPage(): JSX.Element {
  const { t } = useTranslation()
  return (
    <main className="flex min-h-svh items-center justify-center bg-background p-8">
      <EmptyState
        title={<span className="text-headline-md">{t('states.notFoundTitle')}</span>}
        description={t('states.notFoundBody')}
        action={
          <Link to="/" className={buttonClasses('secondary', 'sm')}>
            {t('site.nav.home')}
          </Link>
        }
      />
    </main>
  )
}
