import type { SiteContact } from '@vietstar/api-client/catalog'
import { buttonClasses } from '@vietstar/ui'
import { Clock, Mail, MapPin, Phone } from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

/** Contact details entered by staff; fields left empty are not shown. */
export function ContactDetails({ contact }: { contact: SiteContact }) {
  const { t } = useTranslation()
  const tel = contact.phone.replace(/[^\d+]/g, '')
  return (
    <div className="space-y-4">
      {contact.companyName && <p className="text-headline-sm text-foreground">{contact.companyName}</p>}
      <dl className="space-y-3">
        {contact.phone && (
          <Row icon={<Phone aria-hidden />} term={t('site.contact.phone')}>
            <a href={`tel:${tel}`} className="text-primary underline-offset-2 hover:underline tabular-nums">
              {contact.phone}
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

function Row({ icon, term, children }: { icon: ReactNode; term: string; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <span className="mt-0.5 text-muted [&_svg]:size-4 [&_svg]:stroke-[1.75]">{icon}</span>
      <div className="min-w-0">
        <dt className="text-label-sm text-muted uppercase">{term}</dt>
        <dd className="text-body-md text-foreground">{children}</dd>
      </div>
    </div>
  )
}
