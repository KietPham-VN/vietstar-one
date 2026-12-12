import { cva, type VariantProps } from 'class-variance-authority'
import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'
import { Toaster as Sonner, toast } from 'sonner'
import { cn } from '../lib/cn'

const alertVariants = cva('flex gap-3 rounded-sm border px-3 py-2.5 text-body-md [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0', {
  variants: {
    tone: {
      info: 'border-info/25 bg-info-container text-on-info-container',
      success: 'border-success/25 bg-success-container text-on-success-container',
      warning: 'border-warning/30 bg-warning-container text-on-warning-container',
      error: 'border-error/25 bg-error-container text-on-error-container',
    },
  },
  defaultVariants: { tone: 'info' },
})

const icons = { info: Info, success: CheckCircle2, warning: AlertTriangle, error: XCircle }

export interface AlertProps extends Omit<ComponentProps<'div'>, 'title'>, VariantProps<typeof alertVariants> {
  title?: ReactNode
  action?: ReactNode
}

/** Inline status message. Errors use role="alert"; others are polite status updates. */
export function Alert({ tone = 'info', title, action, children, className, ...props }: AlertProps) {
  const Icon = icons[tone ?? 'info']
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={cn(alertVariants({ tone }), className)} {...props}>
      <Icon aria-hidden />
      <div className="min-w-0 flex-1 space-y-0.5">
        {title && <p className="text-label-lg">{title}</p>}
        {children && <div>{children}</div>}
      </div>
      {action && <div className="shrink-0 self-center">{action}</div>}
    </div>
  )
}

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

export function Skeleton({ className, ...props }: ComponentProps<'div'>) {
  return <div aria-hidden className={cn('animate-pulse rounded-xs bg-surface-subtle', className)} {...props} />
}

/** Skeleton rows matching dense 44px table rows. */
export function TableSkeleton({ rows = 5, columns = 4, label }: { rows?: number; columns?: number; label: string }) {
  return (
    <div role="status" aria-live="polite" className="overflow-hidden rounded-md border border-border bg-surface">
      <span className="sr-only">{label}</span>
      <div className="h-10 border-b border-border bg-surface-subtle" />
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="flex h-11 items-center gap-6 border-b border-border px-4 last:border-b-0">
          {Array.from({ length: columns }, (_, column) => (
            <Skeleton key={column} className={cn('h-3', column === 0 ? 'w-48' : 'w-24')} />
          ))}
        </div>
      ))}
    </div>
  )
}

export function Spinner({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={cn('size-4 animate-spin text-muted', className)} fill="none">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.5" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  )
}
