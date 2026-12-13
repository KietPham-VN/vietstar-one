import { Directive, inject, type TemplateRef, viewChild } from '@angular/core'
import { LOGIN_I18N } from '@keycloakify/angular/login/tokens/i18n'
import { KC_LOGIN_CONTEXT } from '@keycloakify/angular/login/tokens/kc-context'
import type { I18n } from '../i18n'
import type { KcContext } from '../KcContext'

/**
 * What a page tells the template (the same slots as Keycloakify's
 * TemplateSlots, so Keycloakify's default pages work in the Vietstar template
 * too), plus an optional one-line description under the title.
 */
export interface PageSlots {
  displayInfo?: boolean
  displayMessage?: boolean
  documentTitle?: string
  description?: string
  headerNode?: () => TemplateRef<HTMLElement> | undefined
  infoNode?: () => TemplateRef<HTMLElement> | undefined
  socialProvidersNode?: () => TemplateRef<HTMLElement> | undefined
}

/** Base of the Vietstar pages: the page's Keycloak context, translations and template slots. */
@Directive()
export abstract class PageBase<P extends KcContext['pageId']> implements PageSlots {
  readonly kcContext = inject<Extract<KcContext, { pageId: P }>>(KC_LOGIN_CONTEXT)
  readonly i18n = inject<I18n>(LOGIN_I18N)

  displayInfo = false
  displayMessage = true
  description: string | undefined

  readonly headerNode = viewChild<TemplateRef<HTMLElement>>('headerNode')
  readonly infoNode = viewChild<TemplateRef<HTMLElement>>('infoNode')
  readonly socialProvidersNode = viewChild<TemplateRef<HTMLElement>>('socialProvidersNode')
}
