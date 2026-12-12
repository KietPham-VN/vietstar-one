import { TransportProvider } from '@connectrpc/connect-query'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { ThemeProvider, Toaster, TooltipProvider } from '@vietstar/ui'
import { I18nextProvider } from 'react-i18next'
import type { AppInstance } from './create-app'
import { i18n } from './i18n'

export function AppRoot({ app }: { app: AppInstance }) {
  return (
    <I18nextProvider i18n={i18n}>
      <ThemeProvider>
        <TooltipProvider>
          <TransportProvider transport={app.transport}>
            <QueryClientProvider client={app.queryClient}>
              <RouterProvider router={app.router} />
            </QueryClientProvider>
          </TransportProvider>
          <Toaster />
        </TooltipProvider>
      </ThemeProvider>
    </I18nextProvider>
  )
}
