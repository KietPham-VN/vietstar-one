import type { JSX } from 'react'
import { EmptyState, PageHeader, Panel, PanelBody } from '@vietstar/ui'
import { ContactActions } from '../../components/catalog/contact-actions'
import { ContactDetails } from '../../components/catalog/contact-details'
import { QueryState } from '../../components/states'
import { hasContact } from '../../lib/catalog'
import { useDocumentMeta } from '../../lib/document-meta'
import { useSiteContact } from './use-site-contact'
import { useSiteName } from './site-meta'

export function ContactPage(): JSX.Element {
  const query = useSiteContact()
  const contact = query.data?.contact
  const site = useSiteName()
  useDocumentMeta({
    title: `${'Liên hệ'} | ${site}`,
    description: `Liên hệ ${site} để được tư vấn thiết bị pha chế cà phê.`,
    canonicalPath: '/contact',
  })
  return (
    <>
      <PageHeader title="Liên hệ" description="Liên hệ Vietstar để được tư vấn, báo giá và hỗ trợ kỹ thuật." />
      <QueryState query={query}>
        <Panel className="max-w-2xl">
          {hasContact(contact) ? (
            <PanelBody className="space-y-5">
              {(contact.phone || contact.zaloPhone) && <ContactActions contact={contact} />}
              <ContactDetails contact={contact} />
            </PanelBody>
          ) : (
            <EmptyState title="Thông tin liên hệ đang được cập nhật." />
          )}
        </Panel>
      </QueryState>
    </>
  )
}
