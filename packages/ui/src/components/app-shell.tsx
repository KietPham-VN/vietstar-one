import { ChevronRight, PanelLeft } from 'lucide-react'
import {
  type ComponentType,
  createContext,
  Fragment,
  type ReactElement,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from 'react'
import { cn } from '../lib/cn'
import { Button } from './button'
import { Drawer } from './dialog'
import { Tooltip, TooltipProvider } from './menu'

const COLLAPSE_KEY = 'vietstar.sidebar-collapsed'

interface SidebarState {
  collapsed: boolean
  /** Closes the mobile drawer after navigating. */
  onNavigate: () => void
}

const SidebarContext = createContext<SidebarState>({ collapsed: false, onNavigate: () => {} })

export interface AppShellLabels {
  skipToContent: string
  navigation: string
  collapse: string
  expand: string
  openNavigation: string
  closeNavigation: string
}

export interface AppShellProps {
  /** Product mark shown at the top of the sidebar; receives the collapsed state. */
  brand: (collapsed: boolean) => ReactNode
  /** Sidebar sections and links (SidebarSection / SidebarLink). */
  navigation: ReactNode
  /** Left side of the 48px top bar, typically Breadcrumbs. */
  topbar?: ReactNode
  /** Right side of the top bar: theme toggle, language, user menu. */
  actions?: ReactNode
  labels: AppShellLabels
  children: ReactNode
}

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(query).matches)
  useEffect(() => {
    const media = window.matchMedia?.(query)
    if (!media) return
    const update = () => setMatches(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [query])
  return Boolean(matches)
}

/**
 * Authenticated application frame: Solid Graphite sidebar (240px, collapsible to
 * 64px) and a 48px top bar. Below 1024px the sidebar becomes a slide-over drawer.
 */
export function AppShell({ brand, navigation, topbar, actions, labels, children }: AppShellProps) {
  const desktop = useMediaQuery('(min-width: 1024px)')
  const [collapsed, setCollapsed] = useState(() => typeof window !== 'undefined' && window.localStorage.getItem(COLLAPSE_KEY) === '1')
  const [drawerOpen, setDrawerOpen] = useState(false)

  function toggleSidebar() {
    if (!desktop) {
      setDrawerOpen(true)
      return
    }
    setCollapsed((value) => {
      window.localStorage.setItem(COLLAPSE_KEY, value ? '0' : '1')
      return !value
    })
  }

  const railCollapsed = desktop && collapsed
  const toggleLabel = desktop ? (collapsed ? labels.expand : labels.collapse) : labels.openNavigation

  // The collapsed rail is the only place with tooltips, so the shell provides
  // their shared timing (and the public website never loads them).
  return (
    <TooltipProvider>
      <div className="flex min-h-svh bg-background">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-sm focus:bg-surface focus:px-3 focus:py-2 focus:text-label-lg focus:shadow-overlay"
        >
          {labels.skipToContent}
        </a>
        <aside
          data-collapsed={railCollapsed}
          className={cn(
            'group/sidebar sticky top-0 hidden h-svh shrink-0 flex-col border-r border-sidebar-border bg-sidebar transition-[width] duration-100 ease-out lg:flex',
            railCollapsed ? 'w-16' : 'w-60',
          )}
        >
          <div className="flex h-12 shrink-0 items-center border-b border-sidebar-border px-3">{brand(railCollapsed)}</div>
          <SidebarContext.Provider value={{ collapsed: railCollapsed, onNavigate: () => {} }}>
            <nav aria-label={labels.navigation} className="flex-1 space-y-5 overflow-y-auto px-2 py-3">
              {navigation}
            </nav>
          </SidebarContext.Provider>
        </aside>

        <Drawer
          open={drawerOpen && !desktop}
          onClose={() => setDrawerOpen(false)}
          side="left"
          title={brand(false)}
          closeLabel={labels.closeNavigation}
          className="max-w-[280px] border-sidebar-border bg-sidebar [&_h2]:text-sidebar-strong"
        >
          <SidebarContext.Provider value={{ collapsed: false, onNavigate: () => setDrawerOpen(false) }}>
            <nav aria-label={labels.navigation} className="space-y-5 px-2 py-3">
              {navigation}
            </nav>
          </SidebarContext.Provider>
        </Drawer>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-3 border-b border-border bg-surface px-3 lg:px-4">
            <Button
              variant="ghost"
              size="icon"
              aria-label={toggleLabel}
              title={toggleLabel}
              aria-expanded={desktop ? !collapsed : drawerOpen}
              onClick={toggleSidebar}
            >
              <PanelLeft aria-hidden />
            </Button>
            <div className="min-w-0 flex-1">{topbar}</div>
            {actions && <div className="flex items-center gap-1">{actions}</div>}
          </header>
          <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-5 focus:outline-none lg:px-6">
            {children}
          </main>
        </div>
      </div>
    </TooltipProvider>
  )
}

export function SidebarSection({ title, children }: { title?: ReactNode; children: ReactNode }) {
  const { collapsed } = useContext(SidebarContext)
  return (
    <div className="space-y-0.5">
      {title &&
        (collapsed ? (
          <div aria-hidden className="mx-2 mb-2 h-px bg-sidebar-border" />
        ) : (
          <p className="px-2 pb-1 text-label-sm text-sidebar-foreground/80 uppercase">{title}</p>
        ))}
      <ul className="space-y-0.5">{children}</ul>
    </div>
  )
}

export interface SidebarLinkRenderProps {
  className: string
  children: ReactNode
  onClick: () => void
}

/**
 * One navigation entry. `render` supplies the router link, so the shell stays
 * router-agnostic: `render={(props) => <Link to="/users" {...props} />}`.
 * Active links (aria-current="page" or data-status="active") use Deep Forest Green.
 */
export function SidebarLink({
  icon: Icon,
  label,
  render,
}: {
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean; strokeWidth?: number }>
  label: string
  render: (props: SidebarLinkRenderProps) => ReactElement
}) {
  const { collapsed, onNavigate } = useContext(SidebarContext)
  const link = render({
    onClick: onNavigate,
    className: cn(
      'flex h-8 items-center gap-2.5 rounded-sm px-2 text-label-lg text-sidebar-foreground',
      'transition-colors duration-100 ease-out hover:bg-sidebar-hover hover:text-sidebar-strong',
      'focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-sidebar-strong',
      'aria-[current=page]:bg-sidebar-active aria-[current=page]:text-sidebar-on-active',
      'data-[status=active]:bg-sidebar-active data-[status=active]:text-sidebar-on-active',
      collapsed && 'justify-center px-0',
    ),
    children: (
      <>
        <Icon aria-hidden strokeWidth={1.75} className="size-4 shrink-0" />
        <span className={cn('truncate', collapsed && 'sr-only')}>{label}</span>
      </>
    ),
  })
  return <li>{collapsed ? <Tooltip content={label}>{link}</Tooltip> : link}</li>
}

export interface BreadcrumbItem {
  label: ReactNode
  /** Renders a link for every item but the last. */
  link?: (className: string) => ReactElement
}

export function Breadcrumbs({ items, label }: { items: BreadcrumbItem[]; label: string }) {
  return (
    <nav aria-label={label} className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1.5 text-body-md">
        {items.map((item, index) => {
          const last = index === items.length - 1
          return (
            <Fragment key={index}>
              {index > 0 && <ChevronRight aria-hidden className="size-3.5 shrink-0 text-faint" />}
              <li className={cn('min-w-0 truncate', last ? 'text-label-lg text-foreground' : 'text-muted')}>
                {last || !item.link ? (
                  <span aria-current={last ? 'page' : undefined}>{item.label}</span>
                ) : (
                  item.link('hover:text-foreground')
                )}
              </li>
            </Fragment>
          )
        })}
      </ol>
    </nav>
  )
}
