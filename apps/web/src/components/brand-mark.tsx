import { cn } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'

/**
 * Product mark: a flat Deep Forest Green tile with the initials, plus the
 * product name. `inverted` is for the Graphite sidebar.
 */
export function BrandMark({ compact, inverted, className }: { compact?: boolean; inverted?: boolean; className?: string }) {
  const { t } = useTranslation()
  return (
    <span className={cn('flex min-w-0 items-center gap-2.5', compact && 'w-full justify-center', className)}>
      <span
        aria-hidden
        className="flex size-7 shrink-0 items-center justify-center rounded-sm bg-primary font-mono text-label-md text-on-primary dark:bg-sidebar-active dark:text-sidebar-on-active"
      >
        V1
      </span>
      <span className={cn('min-w-0 leading-tight', compact && 'sr-only')}>
        <span className={cn('block truncate text-headline-sm', inverted ? 'text-sidebar-strong' : 'text-foreground')}>
          {t('common.appName')}
        </span>
        <span className={cn('block truncate text-label-sm uppercase', inverted ? 'text-sidebar-foreground' : 'text-muted')}>
          {t('ui.shell.tagline')}
        </span>
      </span>
    </span>
  )
}
