import { TransportProvider } from '@connectrpc/connect-query'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { ThemeProvider } from '@vietstar/ui'
import { lazy, Suspense } from 'react'
import { RootErrorBoundary } from './components/route-error'
import type { AppInstance } from './create-app'

const Toaster = lazy(() => import('./components/toaster').then((module) => ({ default: module.Toaster })))

export function AppRoot({ app }: { app: AppInstance }) {
  return (
    <RootErrorBoundary>
      <ThemeProvider>
        <TransportProvider transport={app.transport}>
          <QueryClientProvider client={app.queryClient}>
            <RouterProvider router={app.router} />
          </QueryClientProvider>
        </TransportProvider>
        <Suspense fallback={null}>
          <Toaster />
        </Suspense>
      </ThemeProvider>
    </RootErrorBoundary>
  )
}
