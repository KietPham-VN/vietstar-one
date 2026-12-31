import { type ApplicationRef, createComponent, DestroyRef, DOCUMENT, effect, inject, Injectable, untracked } from '@angular/core'
import { NavigationCancel, NavigationEnd, NavigationError, NavigationStart, Router } from '@angular/router'
import { ANALYTICS_ID } from '../../core/analytics/analytics-id'
import { DocumentMeta } from '../../core/seo/document-meta'
import { AnalyticsConsent } from './analytics-consent'
import { ConsentBanner } from './consent-banner'
import { pagePath } from './page-path'

/** The pages that are measured: home, the catalog and its products. Not the contact page, where visitors type who they are. */
const MEASURED = /^\/(?:products(?:\/([^/]+))?)?$/

/** Campaign tags the shop puts on its own links: short words, so that no address or number of a visitor passes. */
const CAMPAIGN = ['utm_source', 'utm_medium', 'utm_campaign']
const WORD = /^(?!.*\d{6})(?!(?:\D*\d){8})[\w.-]{1,60}$/

type AnalyticsWindow = Window & { dataLayer?: unknown[] } & Record<`ga-disable-${string}`, boolean | undefined>

/**
 * Google Analytics 4 of the website, with the visitor's consent and nothing of who they are. Google's script is not
 * requested before they agree. What is sent is decided here: the page's path without its query, its title, and that a
 * product was viewed, the catalog searched or filtered, or a way to contact the shop used; never what was typed. On
 * every other page, and once consent is withdrawn, Google's own switch keeps its script from sending anything, what it
 * would collect by itself included.
 */
@Injectable({ providedIn: 'root' })
export class WebsiteAnalytics {
  private readonly document = inject(DOCUMENT)
  private readonly window = this.document.defaultView as unknown as AnalyticsWindow
  private readonly router = inject(Router)
  private readonly meta = inject(DocumentMeta)
  private readonly consent = inject(AnalyticsConsent)
  private id = ''
  private loaded = false
  /** What Google's script was last told. */
  private allowed = false
  /** The opened page that is not told yet: its title comes with its data. */
  private opened: { path: string; query: Record<string, unknown> } | undefined
  /** The measured page on screen, once told. */
  private current: { path: string; query: Record<string, unknown> } | undefined
  private location = ''
  /** From the first step of a navigation until it ends, whatever its end. */
  private leaving = false

  constructor() {
    this.router.events.subscribe((event) => {
      if (event instanceof NavigationStart) this.leaving = true
      else if (event instanceof NavigationEnd || event instanceof NavigationCancel || event instanceof NavigationError) this.leaving = false
      if (event instanceof NavigationEnd) this.arrived()
      else this.guard()
    })
    effect(() => {
      this.meta.title()
      const choice = this.consent.choice()
      untracked(() => {
        if (choice === 'granted') this.resume()
        else this.withdraw()
      })
    })
    const pressed = ({ target }: Event) => {
      const link = target instanceof Element ? target.closest('a')?.getAttribute('href') : undefined
      const method = link ? contactMethod(link) : undefined
      if (method) this.send('contact_action', { method })
    }
    // In the capture phase, before the router acts on the link.
    this.document.addEventListener('click', pressed, true)
    inject(DestroyRef).onDestroy(() => {
      this.document.removeEventListener('click', pressed, true)
    })
  }

  start(id: string): void {
    this.id = id
    this.arrived()
    if (this.consent.choice() === 'granted') this.tell()
  }

  private arrived(): void {
    const path = pagePath(this.router)
    const query = this.router.parseUrl(this.router.url).queryParams
    const page = MEASURED.test(path) ? { path, query } : undefined
    const before = this.current
    // The same page with another search or filter is no new view.
    const same = page !== undefined && before?.path === path
    this.opened = same ? undefined : page
    this.current = same ? page : undefined
    this.guard()
    if (same) this.searched(before.query, query)
  }

  /** After a new yes on a page that was told already, only Google's switches change. */
  private resume(): void {
    if (this.current && !this.allowed) this.load()
    this.guard()
    this.tell()
  }

  /** Tells the page that was opened, once its title is written. */
  private tell(): void {
    const page = this.opened
    if (!page || this.id === '') return
    const slug = MEASURED.exec(page.path)?.[1]
    // An address of no product may be anything somebody typed. Until the product is there, the link is the last page's.
    const canonical = this.document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href
    if (slug && (!canonical || new URL(canonical).pathname !== page.path)) return
    this.opened = undefined
    this.current = page
    this.load()
    this.guard()
    const origin = this.document.location.origin
    const first = this.location === ''
    const referrer = first ? externalOrigin(this.document.referrer, origin) : this.location
    this.location = `${origin}${page.path}`
    // For everything Google's script sends from here on, so that it never reads the address itself.
    this.gtag('set', {
      page_location: `${this.location}${first ? campaign(page.query) : ''}`,
      page_referrer: referrer,
      page_title: this.meta.title().text,
    })
    this.send('page_view', {})
    if (slug) this.send('view_item', { items: [{ item_id: slug }] })
    this.searched({}, page.query)
  }

  private searched(before: Record<string, unknown>, query: Record<string, unknown>): void {
    if (this.current?.path !== '/products') return
    if (query['q'] && query['q'] !== before['q']) this.send('catalog_search', {})
    for (const name of ['category', 'condition']) {
      const value = query[name]
      if (value !== before[name] && typeof value === 'string' && /^[a-z_]{1,40}$/.test(value)) {
        this.send('catalog_filter', { filter: name, value })
      }
    }
  }

  private send(name: string, parameters: object): void {
    if (this.current && this.consent.choice() === 'granted') this.gtag('event', name, parameters)
  }

  /** Consent first, then the script, as Google asks. Advertising stays denied. */
  private load(): void {
    if (!this.loaded) {
      const denied = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' }
      this.gtag('consent', 'default', { ...denied, analytics_storage: 'denied' })
    }
    if (!this.allowed) this.gtag('consent', 'update', { analytics_storage: 'granted' })
    this.allowed = true
    if (this.loaded) return
    this.loaded = true
    this.gtag('js', new Date())
    this.gtag('config', this.id, {
      send_page_view: false,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
      cookie_domain: 'none',
      cookie_expires: 365 * 24 * 60 * 60,
      cookie_flags: this.document.location.protocol === 'https:' ? 'SameSite=Lax;Secure' : 'SameSite=Lax',
    })
    const script = this.document.createElement('script')
    script.async = true
    script.src = `https://www.googletagmanager.com/gtag/js?id=${this.id}`
    this.document.head.append(script)
  }

  private withdraw(): void {
    this.guard()
    if (this.allowed) this.gtag('consent', 'update', { analytics_storage: 'denied' })
    this.allowed = false
    for (const cookie of this.document.cookie.split('; ')) {
      const name = cookie.split('=')[0] ?? ''
      if (/^_ga(?:_|$)/.test(name)) this.document.cookie = `${name}=; path=/; max-age=0`
    }
  }

  /**
   * Google's switch for a measurement id: with it on, its script sends nothing. It is off only on a measured page that is
   * told, with consent, and while no other page is being opened: Google's script may watch the address change.
   */
  private guard(): void {
    this.window[`ga-disable-${this.id}`] = this.leaving || !this.current || this.consent.choice() !== 'granted'
  }

  /** Google's script reads `arguments` objects from the queue; it ignores arrays. */
  private gtag(...command: unknown[]): void {
    this.window.dataLayer ??= []
    this.window.dataLayer.push(
      (
        function () {
          // eslint-disable-next-line prefer-rest-params
          return arguments
        } as (...given: unknown[]) => unknown
      )(...command),
    )
  }
}

function contactMethod(link: string): string | undefined {
  if (link.startsWith('tel:')) return 'phone'
  if (link.startsWith('mailto:')) return 'email'
  if (link.startsWith('https://zalo.me/')) return 'zalo'
  return /^\/contact(?:[?#]|$)/.test(link) ? 'contact_page' : undefined
}

function externalOrigin(referrer: string, own: string): string {
  const origin = URL.canParse(referrer) ? new URL(referrer).origin : ''
  return origin === own || origin === 'null' ? '' : origin
}

function campaign(query: Record<string, unknown>): string {
  const tags = CAMPAIGN.flatMap((name) => {
    const value = query[name]
    return typeof value === 'string' && WORD.test(value) ? [`${name}=${value}`] : []
  })
  return tags.length > 0 ? `?${tags.join('&')}` : ''
}

/** Puts the question on the page and starts measuring once it is answered with yes. Once a document (site-layout.ts). */
export function measureWebsite(app: ApplicationRef): void {
  const document = app.injector.get(DOCUMENT)
  if (document.querySelector('vs-consent-banner')) return
  const banner = createComponent(ConsentBanner, { environmentInjector: app.injector })
  document.body.prepend(banner.location.nativeElement as HTMLElement)
  app.attachView(banner.hostView)
  app.injector.get(WebsiteAnalytics).start(app.injector.get(ANALYTICS_ID))
}
