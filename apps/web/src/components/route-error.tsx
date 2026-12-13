import type { ErrorComponentProps } from '@tanstack/react-router'
import { useRouter } from '@tanstack/react-router'
import { ErrorState as UiErrorState } from '@vietstar/ui'
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { isChunkLoadError } from '../lib/chunk-reload'
import { ErrorState } from './states'

/**
 * Router error component for every route: the Vietnamese error state with a
 * retry that reloads the route's data. When the route's code itself failed to
 * load (usually after a deployment), retrying means reloading the page.
 */
export function RouteError({ error }: ErrorComponentProps) {
  const router = useRouter()
  if (isChunkLoadError(error)) {
    return (
      <div className="mx-auto max-w-lg p-8">
        <UiErrorState
          title="Không thể tải dữ liệu"
          description="Không tải được phần này của ứng dụng. Ứng dụng có thể vừa được cập nhật; hãy tải lại trang."
          retryLabel="Tải lại trang"
          onRetry={() => window.location.reload()}
        />
      </div>
    )
  }
  return (
    <div className="mx-auto max-w-lg p-8">
      <ErrorState error={error} onRetry={() => void router.invalidate()} />
    </div>
  )
}

/**
 * Last-resort boundary around the providers and the router. It must not
 * depend on any provider.
 */
export class RootErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null }

  static getDerivedStateFromError(error: unknown) {
    return { error }
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('Unhandled application error', error, info.componentStack)
  }

  render() {
    if (this.state.error === null) return this.props.children
    const chunk = isChunkLoadError(this.state.error)
    return (
      <main className="flex min-h-svh items-center justify-center bg-background p-8">
        <UiErrorState
          title="Không thể tải dữ liệu"
          description={
            chunk
              ? 'Không tải được phần này của ứng dụng. Ứng dụng có thể vừa được cập nhật; hãy tải lại trang.'
              : 'Đã xảy ra lỗi không mong muốn. Vui lòng thử lại.'
          }
          retryLabel="Tải lại trang"
          onRetry={() => window.location.reload()}
        />
      </main>
    )
  }
}
