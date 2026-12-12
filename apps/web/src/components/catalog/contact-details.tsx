import type { SiteContact } from '@vietstar/api-client/catalog'
import { buttonClasses } from '@vietstar/ui'
import { Clock, Mail, MapPin, MessageCircle, Phone } from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { telHref, zaloHref } from '../../lib/catalog'

/** Contact details entered by staff; fields left empty are not shown. */
export function ContactDetails({ contact }: { contact: SiteContact }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-4">
      {contact.companyName && <p className="text-headline-sm text-foreground">{contact.companyName}</p>}
      <dl className="space-y-3">
        {contact.phone && (
          <Row icon={<Phone aria-hidden />} term={t('site.contact.phone')}>
            <a href={telHref(contact.phone)} className="text-primary underline-offset-2 hover:underline tabular-nums">
              {contact.phone}
            </a>
          </Row>
        )}
        {contact.zaloPhone && (
          <Row icon={<MessageCircle aria-hidden />} term={t('site.contact.zaloNumber')}>
            <a
              href={zaloHref(contact.zaloPhone)}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary underline-offset-2 hover:underline tabular-nums"
            >
              {contact.zaloPhone}
              <span className="sr-only"> {t('common.opensInNewTab')}</span>
            </a>
          </Row>
        )}
        {contact.email && (
          <Row icon={<Mail aria-hidden />} term={t('site.contact.email')}>
            <a href={`mailto:${contact.email}`} className="break-all text-primary underline-offset-2 hover:underline">
              {contact.email}
            </a>
          </Row>
        )}
        {contact.address && (
          <Row icon={<MapPin aria-hidden />} term={t('site.contact.address')}>
            <span className="whitespace-pre-line">{contact.address}</span>
          </Row>
        )}
        {contact.businessHours && (
          <Row icon={<Clock aria-hidden />} term={t('site.contact.hours')}>
            <span className="whitespace-pre-line">{contact.businessHours}</span>
          </Row>
        )}
      </dl>
      {contact.mapUrl && (
        <a href={contact.mapUrl} target="_blank" rel="noopener noreferrer" className={buttonClasses('secondary', 'sm')}>
          <MapPin aria-hidden />
          {t('site.contact.map')}
        </a>
      )}
    </div>
  )
}

/** One term and value; `dt` and `dd` are direct children of the group, as `dl` requires. */
function Row({ icon, term, children }: { icon: ReactNode; term: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-3">
      <dt className="col-span-2 flex items-center gap-3 text-label-sm text-muted uppercase">
        <span className="flex text-muted [&_svg]:size-4 [&_svg]:stroke-[1.75]">{icon}</span>
        {term}
      </dt>
      <dd className="col-start-2 text-body-md text-foreground">{children}</dd>
    </div>
  )
}
