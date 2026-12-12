import { Search } from 'lucide-react'
import type { ComponentProps } from 'react'
import { cn } from '../lib/cn'

export const controlClasses = cn(
  'h-9 w-full min-w-0 rounded-sm border border-border-strong bg-surface px-3 text-body-md text-foreground',
  'transition-colors duration-100 ease-out',
  'focus-visible:border-primary focus-visible:outline-1 focus-visible:outline-offset-0 focus-visible:outline-primary',
  'disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:opacity-70',
  'read-only:bg-surface-subtle',
  'aria-invalid:border-error aria-invalid:focus-visible:outline-error',
)

export function Input({ className, type = 'text', ...props }: ComponentProps<'input'>) {
  return <input type={type} className={cn(controlClasses, className)} {...props} />
}

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return <textarea className={cn(controlClasses, 'h-auto min-h-20 py-2', className)} {...props} />
}

/** Native select, styled like the other controls (keyboard and screen-reader behavior stay native). */
export function NativeSelect({ className, ...props }: ComponentProps<'select'>) {
  return (
    <select
      className={cn(
        controlClasses,
        'appearance-none bg-[length:16px] bg-[right_8px_center] bg-no-repeat pr-8',
        "bg-[url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%2371777d' stroke-width='1.75'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")]",
        className,
      )}
      {...props}
    />
  )
}

export function Label({ className, ...props }: ComponentProps<'label'>) {
  return <label className={cn('text-label-md text-foreground', className)} {...props} />
}

/** Search field with a leading icon and a visually hidden label (the placeholder repeats it). */
export function SearchInput({
  id,
  label,
  className,
  inputClassName,
  ...props
}: Omit<ComponentProps<'input'>, 'type'> & { id: string; label: string; inputClassName?: string }) {
  return (
    <div className={cn('relative min-w-60 flex-1 sm:max-w-sm', className)}>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" />
      <input id={id} type="search" placeholder={label} className={cn(controlClasses, 'pl-8', inputClassName)} {...props} />
    </div>
  )
}
