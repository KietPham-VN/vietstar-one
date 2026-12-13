import { PRODUCT_TRANSITIONS } from './product-transition-copy'
import type { Product } from '@vietstar/api-client/catalog'
import { Button, buttonClasses } from '@vietstar/ui'
import { Archive, ExternalLink, Eye, EyeOff, RotateCcw } from 'lucide-react'
import type { ProductCapabilities, Transition } from './product-capabilities'

const TRANSITION_BUTTONS = {
  publish: { icon: Eye, variant: 'primary' },
  unpublish: { icon: EyeOff, variant: 'secondary' },
  archive: { icon: Archive, variant: 'destructive-outline' },
  restore: { icon: RotateCcw, variant: 'secondary' },
} as const

/** The public page link for live products and the status changes this user may make. */
export function ProductStatusActions({
  product,
  capabilities,
  live,
  onTransition,
}: {
  product: Product
  capabilities: ProductCapabilities
  live: boolean
  onTransition: (transition: Transition) => void
}) {
  return (
    <>
      {live && (
        <a href={`/products/${product.slug}`} target="_blank" rel="noopener" className={buttonClasses('secondary')}>
          <ExternalLink aria-hidden />
          Xem trên website
        </a>
      )}
      {capabilities.transitions.map((transition) => {
        const { icon: Icon, variant } = TRANSITION_BUTTONS[transition]
        return (
          <Button
            key={transition}
            variant={variant}
            disabled={transition === 'publish' && capabilities.publishNeedsPhoto}
            onClick={() => onTransition(transition)}
          >
            <Icon aria-hidden />
            {PRODUCT_TRANSITIONS[transition].label}
          </Button>
        )
      })}
    </>
  )
}
