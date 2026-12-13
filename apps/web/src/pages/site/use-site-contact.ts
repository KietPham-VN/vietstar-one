import { useQuery } from '@connectrpc/connect-query'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'

/** Contact details change rarely; every website page shares one copy. */
export const SITE_CONTACT_STALE_MS = 5 * 60_000

/** The contact details staff entered, as every website page reads them. */
export function useSiteContact() {
  return useQuery(PublicCatalogService.method.getSiteContact, {}, { staleTime: SITE_CONTACT_STALE_MS })
}
