import { Link, Outlet } from '@tanstack/react-router'
import { useState } from 'react'
import { SiteHeader } from './site-header'
import { useSiteContact } from './use-site-contact'

/** Public website frame: brand, navigation, theme, and a footer with the contact details. */
export function SiteLayout() {
  return (
    <div className="flex min-h-svh flex-col bg-background">
      <a
        href="#main"
        className="sr-only z-50 rounded-sm bg-surface px-3 py-2 text-label-lg text-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:outline-2 focus:outline-ring"
      >
        Chuyển đến nội dung chính
      </a>
      <SiteHeader />
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 focus:outline-none">
        <Outlet />
      </main>
      <SiteFooter />
    </div>
  )
}

function SiteFooter() {
  const contact = useSiteContact().data?.contact
  const [year] = useState(() => new Date().getFullYear())
  const lines = [contact?.companyName, contact?.phone, contact?.email].filter(Boolean)
  return (
    <footer className="border-t border-border bg-surface">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-5 text-body-sm text-muted">
        <p>{`© ${year} Vietstar`}</p>
        {lines.length > 0 && <p className="tabular-nums">{lines.join(' · ')}</p>}
        <Link to="/contact" className="text-primary underline-offset-2 hover:underline">
          Liên hệ
        </Link>
      </div>
    </footer>
  )
}
