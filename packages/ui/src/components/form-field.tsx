import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { cn } from '../lib/cn'
import { Label } from './input'

export interface FormFieldProps {
  id: string
  label: ReactNode
  required?: boolean
  hint?: ReactNode
  /** Validation messages, shown beneath the control with role="alert". */
  errors?: readonly string[]
  /** A single control; it receives aria-invalid and aria-describedby. */
  children: ReactNode
  className?: string
  /** Text shown after the label, e.g. a "Forgot password?" link. */
  labelAside?: ReactNode
}

/** Top-aligned label, control, hint and inline validation for one field. */
export function FormField({ id, label, required, hint, errors = [], children, className, labelAside }: FormFieldProps) {
  const hintId = hint ? `${id}-hint` : undefined
  const errorId = errors.length > 0 ? `${id}-error` : undefined
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined
  const control = isValidElement(children)
    ? cloneElement(children as ReactElement<Record<string, unknown>>, {
        'aria-invalid': errors.length > 0 || undefined,
        'aria-describedby': describedBy,
        'aria-required': required || undefined,
      })
    : children
  return (
    <div className={cn('space-y-1.5', className)}>
      <div className="flex items-baseline justify-between gap-2">
        <span>
          <Label htmlFor={id}>{label}</Label>
          {/* Outside the label so the accessible name stays exact; aria-required carries the meaning. */}
          {required && (
            <span aria-hidden className="ml-0.5 text-label-md text-error">
              *
            </span>
          )}
        </span>
        {labelAside}
      </div>
      {control}
      {hint && (
        <p id={hintId} className="text-body-sm text-muted">
          {hint}
        </p>
      )}
      {errors.length > 0 && (
        <div id={errorId} role="alert" className="space-y-0.5 text-body-sm text-error dark:text-on-error-container">
          {errors.map((message) => (
            <p key={message}>{message}</p>
          ))}
        </div>
      )}
    </div>
  )
}
