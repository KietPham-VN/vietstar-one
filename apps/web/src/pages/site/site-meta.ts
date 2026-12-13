import { useTranslation } from 'react-i18next'
import { useSiteContact } from './use-site-contact'

/** The company name staff entered, or the default brand. */
export function useSiteName(): string {
  const { t } = useTranslation()
  const contact = useSiteContact().data?.contact
  return contact?.companyName || t('site.brand')
}
