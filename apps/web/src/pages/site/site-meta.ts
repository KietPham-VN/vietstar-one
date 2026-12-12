import { useQuery } from '@connectrpc/connect-query'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { useTranslation } from 'react-i18next'
import { SITE_CONTACT_STALE_MS } from './site-layout'

/** The company name staff entered, or the default brand. */
export function useSiteName(): string {
  const { t } = useTranslation()
  const contact = useQuery(PublicCatalogService.method.getSiteContact, {}, { staleTime: SITE_CONTACT_STALE_MS }).data?.contact
  return contact?.companyName || t('site.brand')
}
