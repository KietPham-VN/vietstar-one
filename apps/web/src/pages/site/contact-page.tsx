import type { JSX } from 'react'
import { EmptyState, PageHeader, Panel, PanelBody } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { ContactActions } from '../../components/catalog/contact-actions'
import { ContactDetails } from '../../components/catalog/contact-details'
import { QueryState } from '../../components/states'
import { hasContact } from '../../lib/catalog'
import { useDocumentMeta } from '../../lib/document-meta'
import { useSiteContact } from './use-site-contact'
import { useSiteName } from './site-meta'

export function ContactPage(): JSX.Element {
  const { t } = useTranslation()
  const query = useSiteContact()
  const contact = query.data?.contact
  const site = useSiteName()
  useDocumentMeta({
    title: `${t('site.contact.title')} | ${site}`,
    description: t('site.meta.contactDescription', { site }),
    canonicalPath: '/contact',
  })
  return (
    <>
      <PageHeader title={t('site.contact.title')} description={t('site.contact.description')} />
      <QueryState query={query}>
        <Panel className="max-w-2xl">
          {hasContact(contact) ? (
            <PanelBody className="space-y-5">
              {(contact.phone || contact.zaloPhone) && <ContactActions contact={contact} />}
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
