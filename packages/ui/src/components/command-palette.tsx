import { Search } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { type ComponentType, type KeyboardEvent, useEffect, useId, useMemo, useState } from 'react'
import { cn } from '../lib/cn'
import { Kbd } from './layout'

export interface CommandItem {
  id: string
  label: string
  group: string
  /** Extra text that should match the query (code, path, synonyms). */
  keywords?: string
  icon?: ComponentType<{ className?: string; 'aria-hidden'?: boolean; strokeWidth?: number }>
  onSelect: () => void
}

export interface CommandPaletteLabels {
  title: string
  placeholder: string
  empty: string
  /** Label of the top-bar trigger button. */
  trigger: string
}

/** True on Apple platforms, where the shortcut is ⌘K instead of Ctrl+K. */
function isApple() {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
}

/**
 * Ctrl+K / ⌘K command palette: a filtered list of destinations with
 * combobox semantics (Arrow keys move, Enter opens, Escape closes).
 */
export function CommandPalette({ items, labels }: { items: readonly CommandItem[]; labels: CommandPaletteLabels }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listId = useId()
  const apple = isApple()

  useEffect(() => {
    function onKey(event: globalThis.KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setOpen((value) => !value)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return items
    return items.filter((item) => `${item.label} ${item.group} ${item.keywords ?? ''}`.toLowerCase().includes(needle))
  }, [items, query])

  function close() {
    setOpen(false)
    setQuery('')
    setActive(0)
  }

  function choose(item: CommandItem | undefined) {
    if (!item) return
    close()
    item.onSelect()
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActive((index) => Math.min(index + 1, filtered.length - 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((index) => Math.max(index - 1, 0))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      choose(filtered[active])
    }
  }

  const groups = [...new Set(filtered.map((item) => item.group))]

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={labels.trigger}
        aria-keyshortcuts={apple ? 'Meta+K' : 'Control+K'}
        className={cn(
          'flex h-8 w-8 cursor-pointer items-center justify-center gap-2 rounded-sm border border-border bg-surface px-2 text-body-md text-muted md:w-72 md:justify-start md:px-2.5',
          'transition-colors duration-100 ease-out hover:border-border-strong',
          'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
        )}
      >
        <Search aria-hidden className="size-4" strokeWidth={1.75} />
        {/* Visible text doubles as the accessible name (label in name); screen-reader only on small screens. */}
        <span className="sr-only md:not-sr-only md:min-w-0 md:flex-1 md:text-left">
          <span className="block truncate">{labels.placeholder}</span>
        </span>
        <Kbd className="hidden md:inline">{apple ? '⌘K' : 'Ctrl K'}</Kbd>
      </button>
      <DialogPrimitive.Root open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-overlay data-[state=open]:animate-fade-in" />
          <DialogPrimitive.Content
            aria-describedby={undefined}
            className="fixed top-[12vh] left-1/2 z-50 w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-md border border-border bg-surface shadow-overlay data-[state=open]:animate-surface-in"
          >
            <DialogPrimitive.Title className="sr-only">{labels.title}</DialogPrimitive.Title>
            <div className="flex items-center gap-2 border-b border-border px-3">
              <Search aria-hidden className="size-4 text-faint" strokeWidth={1.75} />
              <input
                role="combobox"
                aria-expanded
                aria-controls={listId}
                aria-activedescendant={filtered[active] ? `${listId}-${filtered[active].id}` : undefined}
                aria-label={labels.title}
                placeholder={labels.placeholder}
                className="h-11 flex-1 bg-transparent text-body-md text-foreground outline-none placeholder:text-faint"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                  setActive(0)
                }}
                onKeyDown={onKeyDown}
              />
              <Kbd>Esc</Kbd>
            </div>
            <div id={listId} role="listbox" aria-label={labels.title} className="max-h-80 overflow-y-auto p-1">
              {filtered.length === 0 && <p className="px-3 py-6 text-center text-body-md text-muted">{labels.empty}</p>}
              {groups.map((group) => (
                <div key={group} role="group" aria-label={group}>
                  <p className="px-2 pt-2 pb-1 text-label-sm text-muted uppercase">{group}</p>
                  {filtered
                    .filter((item) => item.group === group)
                    .map((item) => {
                      const index = filtered.indexOf(item)
                      const Icon = item.icon
                      return (
                        <div
                          key={item.id}
                          id={`${listId}-${item.id}`}
                          role="option"
                          aria-selected={index === active}
                          tabIndex={-1}
                          onMouseMove={() => setActive(index)}
                          onClick={() => choose(item)}
                          onKeyDown={() => {}}
                          className={cn(
                            'flex h-9 cursor-pointer items-center gap-2.5 rounded-xs px-2 text-body-md text-foreground',
                            index === active && 'bg-surface-subtle',
                          )}
                        >
                          {Icon && <Icon aria-hidden className="size-4 text-muted" strokeWidth={1.75} />}
                          <span className="flex-1 truncate">{item.label}</span>
                          {item.keywords && <span className="truncate font-mono text-mono-sm text-faint">{item.keywords}</span>}
                        </div>
                      )
                    })}
                </div>
              ))}
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  )
}
