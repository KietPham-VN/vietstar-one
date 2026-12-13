import { Code } from '@connectrpc/connect'
import { Link } from '@tanstack/react-router'
import {
  buttonClasses,
  EmptyState as UiEmptyState,
  ErrorState as UiErrorState,
  LoadingState as UiLoadingState,
  PermissionDeniedState as UiPermissionDeniedState,
  TableSkeleton,
} from '@vietstar/ui'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { errorMessageKey, hasCode } from '../lib/errors'

export function LoadingState({ label }: { label?: string }) {
  const { t } = useTranslation()
  return <UiLoadingState label={label ?? t('common.loading')} />
}

export function EmptyState({ title, description, action }: { title: ReactNode; description?: ReactNode; action?: ReactNode }) {
  return <UiEmptyState title={title} description={description} action={action} />
}

/** 403 state. `compact` hides the navigation action when shown inside a panel. */
export function PermissionDeniedState({ compact, code }: { compact?: boolean; code?: string }) {
  const { t } = useTranslation()
  return (
    <UiPermissionDeniedState
      title={t('states.permissionDeniedTitle')}
      description={t('states.permissionDeniedBody')}
      code={code}
      action={
        !compact && (
          <Link to="/dashboard" className={buttonClasses('secondary', 'sm')}>
            {t('states.goHome')}
          </Link>
        )
      }
    />
  )
}

/** Error state for failed loads; PermissionDenied gets its own dedicated state. */
export function ErrorState({ error, onRetry, compact }: { error: unknown; onRetry?: () => void; compact?: boolean }) {
  const { t } = useTranslation()
  if (hasCode(error, Code.PermissionDenied)) return <PermissionDeniedState compact={compact} />
  return (
    <UiErrorState
      title={t('states.errorTitle')}
      description={t(errorMessageKey(error))}
      retryLabel={t('common.retry')}
      onRetry={onRetry}
    />
  )
}

interface QueryLike {
  isPending: boolean
  isError: boolean
  error: unknown
  refetch: () => unknown
  /** Infinite queries: only loading a further page failed; the loaded pages stay. */
  isFetchNextPageError?: boolean
}

/**
 * Renders the loading or error state of a query, or `children` once data is
 * available. `skeleton` shows table-shaped placeholders while loading.
 */
export function QueryState({
  query,
  children,
  compact,
  skeleton,
  loading,
}: {
  query: QueryLike
  children: ReactNode
  compact?: boolean
  skeleton?: { columns?: number; rows?: number }
  /** Shown while pending, in place of the default. */
  loading?: ReactNode
}) {
  const { t } = useTranslation()
  if (query.isPending) {
    if (loading) return <>{loading}</>
    return skeleton ? <TableSkeleton label={t('common.loading')} columns={skeleton.columns} rows={skeleton.rows} /> : <LoadingState />
  }
  if (query.isError && !query.isFetchNextPageError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} compact={compact} />
  return <>{children}</>
}
