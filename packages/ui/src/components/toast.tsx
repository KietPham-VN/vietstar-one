import type { ReactNode } from 'react'
import { Toaster as Sonner, toast } from 'sonner'

// Kept apart from the other feedback components so pages that never show a
// toast (the public website) do not load the toast library.

/** Toasts appear bottom-right; info and success dismiss themselves, errors persist. */
export function Toaster() {
  return (
    <Sonner
      position="bottom-right"
      gap={8}
      toastOptions={{
        unstyled: true,
        classNames: {
          toast:
            'flex w-[360px] items-start gap-3 rounded-md border border-border bg-surface px-4 py-3 text-body-md text-foreground shadow-overlay',
          title: 'text-label-lg',
          description: 'text-body-sm text-muted',
          success: '[&_[data-icon]]:text-success',
          error: 'border-error/40 [&_[data-icon]]:text-error',
          info: '[&_[data-icon]]:text-info',
          warning: '[&_[data-icon]]:text-warning',
          closeButton: 'text-muted',
        },
      }}
    />
  )
}

export const notify = {
  success: (message: ReactNode) => toast.success(message, { duration: 4000 }),
  info: (message: ReactNode) => toast.info(message, { duration: 4000 }),
  error: (message: ReactNode) => toast.error(message, { duration: Number.POSITIVE_INFINITY, closeButton: true }),
}
