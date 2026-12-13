import { computed, inject, type Signal } from '@angular/core'
import { RESPONSE_INIT } from '@angular/core'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { injectQuery, type QueryRef } from '../../core/query/query'
import { siteNameOf } from './seo'
import type { GetSiteContactResponse } from '@vietstar/api-client/catalog/public'

/** Contact details change rarely; every website page shares one copy. */
const SITE_CONTACT_STALE_MS = 5 * 60_000

/** The contact details staff entered, as every website page reads them. */
export function injectSiteContact(): QueryRef<GetSiteContactResponse> & { siteName: Signal<string> } {
  const query = injectQuery(() => ({ method: PublicCatalogService.method.getSiteContact, input: {}, staleTime: SITE_CONTACT_STALE_MS }))
  return { ...query, siteName: computed(() => siteNameOf(query.data()?.contact)) }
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
