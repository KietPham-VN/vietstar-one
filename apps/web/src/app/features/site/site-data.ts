import { computed, inject, Injectable, RESPONSE_INIT } from '@angular/core'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { injectQuery } from '../../core/query/query'
import { siteNameOf } from './seo'

/**
 * The contact details staff entered, loaded once for the website frame and
 * the page inside it (SiteLayout provides it): one request, and during
 * hydration one use of the response the server rendered with.
 */
@Injectable()
export class SiteContact {
  readonly query = injectQuery(() => ({ method: PublicCatalogService.method.getSiteContact, input: {} }))
  readonly siteName = computed(() => siteNameOf(this.query.data()?.contact))
}

/** The contact details as every website page reads them. */
export function injectSiteContact() {
  const { query, siteName } = inject(SiteContact)
  return { ...query, siteName }
}

/**
 * Sets the HTTP status of the server-rendered response (404 for an unknown
 * product, 503 when the catalog could not be read). No effect in the browser.
 */
export function injectResponseStatus(): (status: number) => void {
  const response = inject(RESPONSE_INIT, { optional: true })
  return (status) => {
    if (response) response.status = status
  }
}
