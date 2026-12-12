import type { JSX } from 'react'
import { useQuery } from '@connectrpc/connect-query'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { PageHeader, Panel, PanelBody } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { ContactDetails } from '../../components/catalog/contact-details'
import { EmptyState, QueryState } from '../../components/states'
import { hasContact } from '../../lib/catalog'
import { SITE_CONTACT_STALE_MS } from './site-layout'

export function ContactPage(): JSX.Element {
  const { t } = useTranslation()
  const query = useQuery(PublicCatalogService.method.getSiteContact, {}, { staleTime: SITE_CONTACT_STALE_MS })
  const contact = query.data?.contact
  return (
    <>
      <PageHeader title={t('site.contact.title')} description={t('site.contact.description')} />
      <QueryState query={query}>
        <Panel className="max-w-2xl">
          {hasContact(contact) ? (
            <PanelBody>
              <ContactDetails contact={contact} />
            </PanelBody>
          ) : (
            <EmptyState title={t('site.contact.notConfigured')} />
          )}
        </Panel>
      </QueryState>
    </>
  )
}
