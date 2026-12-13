import { Link } from '@tanstack/react-router'
import { Button, buttonClasses, cn } from '@vietstar/ui'
import { LogIn, Menu, X } from 'lucide-react'
import { type KeyboardEvent, useId, useRef, useState } from 'react'
import { ThemeSwitcher } from '../../components/theme-switcher'
import { STAFF_HOME } from '../../lib/public-paths'

const NAV = [
  { to: '/', label: 'Trang chủ', exact: true },
  { to: '/products', label: 'Sản phẩm', exact: false },
  { to: '/contact', label: 'Liên hệ', exact: false },
] as const

// One row from 768 px: the links never wrap or scroll. Below that they sit, with
// the theme choice, in a panel under the bar that the menu button opens.
const linkClasses = cn(
  'flex h-11 items-center whitespace-nowrap border-l-2 border-transparent px-3 text-label-lg text-muted',
  'md:-mb-px md:h-14 md:border-b-2 md:border-l-0 md:px-2',
  'transition-colors duration-100 ease-out hover:text-foreground',
  'focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring',
  'data-[status=active]:border-primary data-[status=active]:text-foreground',
)

/** Public website top bar: brand, navigation, theme and the staff portal link. */
export function SiteHeader() {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const toggle = useRef<HTMLButtonElement>(null)

  function onKeyDown(event: KeyboardEvent) {
    if (open && event.key === 'Escape') {
      setOpen(false)
      toggle.current?.focus()
    }
  }

  return (
    <header className="border-b border-border bg-surface" onKeyDown={onKeyDown}>
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 px-4 md:h-14 md:flex-nowrap">
        <Link
          to="/"
          className="flex shrink-0 items-center gap-2.5 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <SiteMark />
        </Link>
        <div className="ml-auto flex h-14 shrink-0 items-center gap-1 md:order-last">
          <div className="hidden md:block">
            <ThemeSwitcher />
          </div>
          <Link to={STAFF_HOME} className={buttonClasses('ghost', 'sm')}>
            <LogIn aria-hidden />
            <span className="hidden lg:inline">Cổng nhân viên</span>
            <span className="sr-only lg:hidden">Cổng nhân viên</span>
          </Link>
          <Button
            ref={toggle}
            variant="ghost"
            size="icon"
            className="md:hidden"
            aria-label="Menu điều hướng"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? <X aria-hidden /> : <Menu aria-hidden />}
          </Button>
        </div>
        <div
          id={panelId}
          className={cn('w-full border-t border-border py-2 md:block md:w-auto md:shrink-0 md:border-0 md:py-0', !open && 'hidden')}
        >
          <nav aria-label="Điều hướng website">
            <ul className="flex flex-col md:flex-row md:gap-1">
              {NAV.map(({ to, label, exact }) => (
                <li key={to}>
                  <Link to={to} activeOptions={{ exact, includeSearch: false }} className={linkClasses} onClick={() => setOpen(false)}>
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          {/* Phones have no room for the theme choice in the bar; it is rendered only while the panel is open. */}
          {open && (
            <div className="mt-2 border-t border-border px-3 pt-3 md:hidden">
              <ThemeSwitcher />
            </div>
          )}
        </div>
      </div>
    </header>
  )
}

function SiteMark() {
  return (
    <>
      <span
        aria-hidden
        className="flex size-8 shrink-0 items-center justify-center rounded-sm bg-primary font-mono text-label-lg text-on-primary dark:bg-sidebar-active dark:text-sidebar-on-active"
      >
        V
      </span>
      <span className="leading-tight whitespace-nowrap">
        <span className="block text-headline-sm text-foreground">Vietstar</span>
        <span className="block text-label-sm text-muted uppercase">Thiết bị cà phê</span>
      </span>
    </>
  )
}
