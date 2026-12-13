import { Clock, Inbox, RefreshCw, ShieldX, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '../lib/cn'
import { Button } from './button'
import { Spinner } from './feedback'

function StateFrame({
  icon,
  title,
  description,
  action,
  tone = 'neutral',
  className,
  testId,
}: {
  icon: ReactNode
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
  tone?: 'neutral' | 'error'
  className?: string
  testId?: string
}) {
  return (
    <div data-testid={testId} className={cn('flex flex-col items-center justify-center gap-3 px-6 py-12 text-center', className)}>
      <span
        className={cn(
          'flex size-10 items-center justify-center rounded-md [&_svg]:size-5',
          tone === 'error' ? 'bg-error-container text-on-error-container' : 'bg-surface-subtle text-muted',
        )}
      >
        {icon}
      </span>
      <div className="max-w-md space-y-1">
        <p className="text-headline-sm text-foreground">{title}</p>
        {description && <p className="text-body-md text-muted">{description}</p>}
      </div>
      {action}
    </div>
  )
}

export function LoadingState({ label, className }: { label: ReactNode; className?: string }) {
  return (
    <div role="status" aria-live="polite" className={cn('flex items-center justify-center gap-2 py-12 text-body-md text-muted', className)}>
      <Spinner />
      <span>{label}</span>
    </div>
  )
}

export function EmptyState({
  title,
  description,
  action,
  className,
}: {
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
  className?: string
}) {
  return <StateFrame icon={<Inbox aria-hidden />} title={title} description={description} action={action} className={className} />
}

export function ErrorState({
  title,
  description,
  retryLabel,
  onRetry,
  className,
}: {
  title: ReactNode
  description?: ReactNode
  retryLabel?: ReactNode
  onRetry?: () => void
  className?: string
}) {
  return (
    <div role="alert">
      <StateFrame
        tone="error"
        icon={<TriangleAlert aria-hidden />}
        title={title}
        description={description}
        className={className}
        action={
          onRetry && (
            <Button variant="secondary" size="sm" onClick={onRetry}>
              <RefreshCw aria-hidden />
              {retryLabel}
            </Button>
          )
        }
      />
    </div>
  )
}

/** 403: the signed-in user lacks the permission for this view or action. */
export function PermissionDeniedState({
  title,
  description,
  code,
  action,
  className,
}: {
  title: ReactNode
  description: ReactNode
  /** The permission key that was required, if known. */
  code?: string
  action?: ReactNode
  className?: string
}) {
  return (
    <StateFrame
      testId="permission-denied"
      tone="error"
      icon={<ShieldX aria-hidden />}
      title={
        <span className="inline-flex flex-wrap items-center justify-center gap-2">
          {title}
          {code && <code className="rounded-xs bg-surface-subtle px-1.5 py-0.5 font-mono text-mono-sm text-muted">{code}</code>}
        </span>
      }
      description={description}
      action={action}
      className={className}
    />
  )
}

/** 401 recovery banner shown when the session has expired. */
export function SessionExpiredBanner({ title, description, action }: { title: ReactNode; description: ReactNode; action?: ReactNode }) {
  return (
    <div
      role="alert"
      data-testid="session-expired"
      className="flex flex-wrap items-center gap-3 rounded-sm border border-warning/30 bg-warning-container px-3 py-2.5 text-on-warning-container"
    >
      <Clock aria-hidden className="size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="text-label-lg">{title}</p>
        <p className="text-body-sm">{description}</p>
      </div>
      {action}
    </div>
  )
}
