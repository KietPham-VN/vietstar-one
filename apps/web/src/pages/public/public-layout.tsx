import { ThemeToggle } from '@vietstar/ui'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { BrandMark } from '../../components/brand-mark'
import { LanguageSwitcher } from '../../components/language-switcher'

/** Frame for pages shown without a session: brand bar, language and theme controls. */
export function PublicFrame({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  return (
    <div className="flex min-h-svh flex-col bg-background">
      <header className="flex h-12 items-center justify-between gap-3 border-b border-border bg-surface px-4">
        <BrandMark />
        <div className="flex items-center gap-1">
          <LanguageSwitcher />
          <ThemeToggle labels={{ toLight: t('ui.theme.toLight'), toDark: t('ui.theme.toDark') }} />
        </div>
      </header>
      <main id="main" className="flex flex-1 items-start justify-center px-4 py-10 sm:items-center">
        {children}
      </main>
    </div>
  )
}

/** Single-column card used by recovery, reset and activation. */
export function PublicLayout({
  title,
  description,
  icon,
  aside,
  children,
}: {
  title: string
  description?: string
  icon?: ReactNode
  /** Rendered above the title, e.g. a back link. */
  aside?: ReactNode
  children: ReactNode
}) {
  return (
    <PublicFrame>
      <section className="w-full max-w-[440px] rounded-md border border-border bg-surface">
        <div className="space-y-3 border-b border-border px-6 pt-5 pb-4">
          {aside}
          <div className="flex items-start gap-3">
            {icon && (
              <span className="flex size-9 shrink-0 items-center justify-center rounded-sm bg-primary-container text-on-primary-container [&_svg]:size-5">
                {icon}
              </span>
            )}
            <div className="space-y-1">
              <h1 className="text-headline-md text-foreground">{title}</h1>
              {description && <p className="text-body-md text-muted">{description}</p>}
            </div>
          </div>
        </div>
        <div className="px-6 py-5">{children}</div>
      </section>
    </PublicFrame>
  )
}
