import type { ComponentProps, ReactNode } from 'react'
import { cn } from '../lib/cn'
import { Label, NativeSelect } from './input'

/** Flat surface section with a 1px border; use sparingly instead of nesting cards. */
export function Panel({ className, ...props }: ComponentProps<'section'>) {
  return <section className={cn('overflow-hidden rounded-md border border-border bg-surface', className)} {...props} />
}

export function PanelHeader({
  title,
  description,
  actions,
  className,
  titleAs: Title = 'h2',
}: {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  className?: string
  titleAs?: 'h2' | 'h3'
}) {
  return (
    <div className={cn('flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3', className)}>
      <div className="min-w-0 space-y-0.5">
        <Title className="text-headline-sm text-foreground">{title}</Title>
        {description && <p className="text-body-sm text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

export function PanelBody({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('px-4 py-4', className)} {...props} />
}

/** Page title row: compact headline, optional meta (code, status) and actions. */
export function PageHeader({
  title,
  description,
  meta,
  actions,
  leading,
  className,
}: {
  title: ReactNode
  description?: ReactNode
  meta?: ReactNode
  actions?: ReactNode
  leading?: ReactNode
  className?: string
}) {
  return (
    <header className={cn('mb-4 flex flex-wrap items-start justify-between gap-4', className)}>
      <div className="flex min-w-0 items-start gap-3">
        {leading}
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-headline-lg text-foreground">{title}</h1>
            {meta}
          </div>
          {description && <p className="text-body-md text-muted">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  )
}

/** Search, filters and a result summary above a table. */
export function FilterToolbar({
  children,
  summary,
  className,
  ...props
}: ComponentProps<'div'> & { summary?: ReactNode }) {
  return (
    <div
      className={cn('mb-3 flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface p-2', className)}
      {...props}
    >
      {children}
      {summary && <div className="ml-auto px-2 text-body-sm text-muted tabular-nums">{summary}</div>}
    </div>
  )
}

export interface FilterSelectProps {
  id: string
  /** Accessible name; the first option already shows what is filtered. */
  label: string
  /** The first option, which clears the filter. */
  allLabel: ReactNode
  options: readonly { value: string; label: ReactNode }[]
  value: string
  onChange: (value: string) => void
  className?: string
}

/** A select for a `FilterToolbar`: an "all" option, then one per value. */
export function FilterSelect({ id, label, allLabel, options, value, onChange, className }: FilterSelectProps) {
  return (
    <div>
      <Label htmlFor={id} className="sr-only">
        {label}
      </Label>
      <NativeSelect id={id} className={className} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{allLabel}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </NativeSelect>
    </div>
  )
}

/** Key/value list for summaries (profile, user header). */
export function DescriptionList({ items, className }: { items: { term: ReactNode; detail: ReactNode }[]; className?: string }) {
  return (
    <dl className={cn('grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3', className)}>
      {items.map((item, index) => (
        <div key={index} className="min-w-0 space-y-0.5">
          <dt className="text-label-sm text-muted uppercase">{item.term}</dt>
          <dd className="truncate text-body-md text-foreground">{item.detail}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Monospaced technical identifier (permission keys, IDs, IP addresses). */
export function Code({ className, ...props }: ComponentProps<'code'>) {
  return <code className={cn('font-mono text-mono-sm text-foreground', className)} {...props} />
}

export function Kbd({ className, ...props }: ComponentProps<'kbd'>) {
  return (
    <kbd
      className={cn('rounded-xs border border-border bg-surface-subtle px-1 font-mono text-label-sm text-muted', className)}
      {...props}
    />
  )
}

/** Initials avatar; no external images. */
export function Avatar({ name, className }: { name: string; className?: string }) {
  const initials =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(-2)
      .map((part) => part[0]?.toUpperCase())
      .join('') || '?'
  return (
    <span
      aria-hidden
      className={cn(
        'inline-flex size-8 shrink-0 items-center justify-center rounded-sm bg-primary text-label-md text-on-primary',
        className,
      )}
    >
      {initials}
    </span>
  )
}
