import { cva, type VariantProps } from 'class-variance-authority'
import type { ComponentProps } from 'react'
import { cn } from '../lib/cn'

const badgeVariants = cva(
  'inline-flex h-5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xs px-1.5 text-label-md tabular-nums',
  {
    variants: {
      tone: {
        neutral: 'bg-surface-subtle text-muted',
        primary: 'bg-primary-container text-on-primary-container',
        success: 'bg-success-container text-on-success-container',
        warning: 'bg-warning-container text-on-warning-container',
        danger: 'bg-error-container text-on-error-container',
        info: 'bg-info-container text-on-info-container',
      },
      variant: {
        solid: '',
        outline: 'border border-border bg-transparent text-muted',
      },
    },
    defaultVariants: { tone: 'neutral', variant: 'solid' },
  },
)

export type BadgeTone = NonNullable<VariantProps<typeof badgeVariants>['tone']>

const dotTone: Record<BadgeTone, string> = {
  neutral: 'bg-faint',
  primary: 'bg-primary',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-error',
  info: 'bg-info',
}

export interface BadgeProps extends ComponentProps<'span'>, VariantProps<typeof badgeVariants> {
  /** Shows a status dot before the label (badge-dot). */
  dot?: boolean
}

export function Badge({ className, tone, variant, dot, children, ...props }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ tone, variant }), className)} {...props}>
      {dot && <span aria-hidden className={cn('size-1.5 rounded-full', dotTone[tone ?? 'neutral'])} />}
      {children}
    </span>
  )
}
