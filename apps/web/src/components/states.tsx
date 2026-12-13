import { Code } from '@connectrpc/connect'
import { Link } from '@tanstack/react-router'
import {
  buttonClasses,
  ErrorState as UiErrorState,
  LoadingState as UiLoadingState,
  PermissionDeniedState as UiPermissionDeniedState,
  TableSkeleton,
} from '@vietstar/ui'
import type { ReactNode } from 'react'
import { errorMessage, hasCode } from '../lib/errors'

export function LoadingState({ label }: { label?: string }) {
  return <UiLoadingState label={label ?? 'Đang tải…'} />
}

/** 403 state. `compact` hides the navigation action when shown inside a panel. */
export function PermissionDeniedState({ compact, code }: { compact?: boolean; code?: string }) {
  return (
    <UiPermissionDeniedState
      title="Không có quyền truy cập"
      description="Tài khoản của bạn không được cấp quyền xem nội dung này. Hãy liên hệ quản trị viên nếu bạn cần quyền truy cập."
      code={code}
      action={
        !compact && (
          <Link to="/dashboard" className={buttonClasses('secondary', 'sm')}>
            Về trang tổng quan
          </Link>
        )
      }
    />
  )
}

/** Error state for failed loads; PermissionDenied gets its own dedicated state. */
export function ErrorState({ error, onRetry, compact }: { error: unknown; onRetry?: () => void; compact?: boolean }) {
  if (hasCode(error, Code.PermissionDenied)) return <PermissionDeniedState compact={compact} />
  return <UiErrorState title="Không thể tải dữ liệu" description={errorMessage(error)} retryLabel="Thử lại" onRetry={onRetry} />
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
  if (query.isPending) {
    if (loading) return <>{loading}</>
    return skeleton ? <TableSkeleton label="Đang tải…" columns={skeleton.columns} rows={skeleton.rows} /> : <LoadingState />
  }
  if (query.isError && !query.isFetchNextPageError)
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} compact={compact} />
  return <>{children}</>
}
