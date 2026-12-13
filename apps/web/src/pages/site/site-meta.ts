import { useSiteContact } from './use-site-contact'

/** The company name staff entered, or the default brand. */
export function useSiteName(): string {
  const contact = useSiteContact().data?.contact
  return contact?.companyName || 'Vietstar'
}
