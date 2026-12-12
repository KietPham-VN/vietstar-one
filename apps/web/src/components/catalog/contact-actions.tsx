import { Link } from '@tanstack/react-router'
import type { SiteContact } from '@vietstar/api-client/catalog'
import { buttonClasses, cn } from '@vietstar/ui'
import { Mail, MessageCircle, Phone } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { telHref, zaloHref } from '../../lib/catalog'

/**
 * Call and Zalo actions from the contact details staff entered. Without a
 * number, a link to the contact page stands in.
 */
export function ContactActions({ contact, className, stretch }: { contact: SiteContact | undefined; className?: string; stretch?: boolean }) {
  const { t } = useTranslation()
  const phone = contact?.phone ?? ''
  const zalo = contact?.zaloPhone ?? ''
  const item = stretch ? 'flex-1 justify-center' : undefined
  return (
    <div className={cn('flex flex-wrap gap-2', className)}>
      {phone && (
        <a href={telHref(phone)} className={cn(buttonClasses('primary'), item)}>
          <Phone aria-hidden />
          <span>
            {t('site.contact.call')} <span className="tabular-nums">{phone}</span>
          </span>
        </a>
      )}
      {zalo && (
        <a
          href={zaloHref(zalo)}
          target="_blank"
          rel="noopener noreferrer"
          className={cn(buttonClasses(phone ? 'secondary' : 'primary'), item)}
        >
          <MessageCircle aria-hidden />
          {t('site.contact.zalo')}
          <span className="sr-only">{t('common.opensInNewTab')}</span>
        </a>
      )}
      {!phone && !zalo && (
        <Link to="/contact" className={cn(buttonClasses('primary'), item)}>
          <Mail aria-hidden />
          {t('site.product.enquire')}
        </Link>
      )}
    </div>
  )
}
