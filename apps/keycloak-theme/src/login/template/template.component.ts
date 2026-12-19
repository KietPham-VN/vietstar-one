import { NgTemplateOutlet } from '@angular/common'
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  DOCUMENT,
  effect,
  type EffectRef,
  forwardRef,
  inject,
  input,
  type Signal,
  type TemplateRef,
  type Type,
  viewChild,
  ViewContainerRef,
} from '@angular/core'
import { Title } from '@angular/platform-browser'
import { KcSanitizePipe } from '@keycloakify/angular/lib/pipes/kc-sanitize'
import { USE_DEFAULT_CSS } from '@keycloakify/angular/lib/tokens/use-default-css'
import { ComponentReference } from '@keycloakify/angular/login/classes/component-reference'
import { LoginResourceInjectorService } from '@keycloakify/angular/login/services/login-resource-injector'
import { LOGIN_CLASSES } from '@keycloakify/angular/login/tokens/classes'
import { LOGIN_I18N } from '@keycloakify/angular/login/tokens/i18n'
import { KC_LOGIN_CONTEXT } from '@keycloakify/angular/login/tokens/kc-context'
import type { ClassKey } from 'keycloakify/login'
import type { I18n } from '../i18n'
import type { KcContext } from '../KcContext'
import { BrandMarkComponent } from '../shared/brand-mark.component'
import { IconComponent, type IconName } from '../shared/icon.component'
import type { PageSlots } from '../shared/page'

/** Pages shown as the two-column sign-in card of the application (decorative photograph beside the form). */
const splitPages: ReadonlySet<KcContext['pageId']> = new Set(['login.ftl', 'login-username.ftl', 'login-password.ftl'])

const pageIcons: Partial<Record<KcContext['pageId'], IconName>> = {
  'login.ftl': 'key-round',
  'login-username.ftl': 'key-round',
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- Keycloak page id mapped to an icon name, not a credential
  'login-password.ftl': 'key-round',
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- Keycloak page id mapped to an icon name, not a credential
  'login-reset-password.ftl': 'key-round',
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- Keycloak page id mapped to an icon name, not a credential
  'login-update-password.ftl': 'key-round',
  'login-verify-email.ftl': 'mail',
  'update-email.ftl': 'mail',
  'login-otp.ftl': 'smartphone',
  'login-config-totp.ftl': 'smartphone',
  'login-reset-otp.ftl': 'smartphone',
  'select-authenticator.ftl': 'shield-check',
  'webauthn-authenticate.ftl': 'fingerprint',
  'webauthn-register.ftl': 'fingerprint',
  'webauthn-error.ftl': 'fingerprint',
  'login-passkeys-conditional-authenticate.ftl': 'fingerprint',
  'logout-confirm.ftl': 'log-out',
  'frontchannel-logout.ftl': 'log-out',
  'error.ftl': 'triangle-alert',
  'login-page-expired.ftl': 'clock',
  'info.ftl': 'info',
  'terms.ftl': 'file-text',
  'login-update-profile.ftl': 'user-round',
  'idp-review-user-profile.ftl': 'user-round',
  'register.ftl': 'user-round',
}

const alertIcons: Record<'success' | 'warning' | 'error' | 'info', IconName> = {
  success: 'circle-check',
  warning: 'triangle-alert',
  error: 'circle-x',
  info: 'info',
}

/**
 * The Vietstar frame of every Keycloak login page: brand bar, one bordered
 * card, page title, Keycloak's message, the page and the "try another way"
 * form. Presentation only: forms, actions and hidden fields come from the
 * pages, unchanged from Keycloak's templates.
 */
@Component({
  selector: 'kc-root',
  templateUrl: 'template.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, KcSanitizePipe, BrandMarkComponent, IconComponent],
  providers: [{ provide: ComponentReference, useExisting: forwardRef(() => TemplateComponent) }],
})
export class TemplateComponent extends ComponentReference {
  protected readonly i18n = inject<I18n>(LOGIN_I18N)
  protected readonly kcContext = inject<KcContext>(KC_LOGIN_CONTEXT)
  override doUseDefaultCss = inject<boolean>(USE_DEFAULT_CSS)
  override classes = inject<Partial<Record<ClassKey, string>>>(LOGIN_CLASSES)

  readonly #document = inject(DOCUMENT)
  readonly #title = inject(Title)
  readonly #cdr = inject(ChangeDetectorRef)
  readonly #resources = inject(LoginResourceInjectorService)
  readonly #effectRef: EffectRef

  readonly page = input<Type<unknown>>()
  readonly userProfileFormFields = input<Type<unknown>>()
  protected readonly pageRef = viewChild('pageRef', { read: ViewContainerRef })

  protected displayInfo = false
  protected displayMessage = true
  protected description: string | undefined
  protected headerNode: Signal<TemplateRef<HTMLElement> | undefined> | undefined
  protected infoNode: Signal<TemplateRef<HTMLElement> | undefined> | undefined
  protected socialProvidersNode: Signal<TemplateRef<HTMLElement> | undefined> | undefined

  protected readonly split = splitPages.has(this.kcContext.pageId)
  protected readonly icon: IconName = pageIcons[this.kcContext.pageId] ?? 'shield-check'
  protected readonly alertIcons = alertIcons

  constructor() {
    super()
    // Keycloak's own scripts only (session polling across tabs, page scripts); no PatternFly CSS.
    this.#resources.injectResource(false)
    this.#document.documentElement.classList.add('vs-html')
    this.#document.body.classList.add('vs-body')

    this.#effectRef = effect(
      () => {
        const page = this.page()
        const pageRef = this.pageRef()
        if (!page || !pageRef) return
        const componentRef = pageRef.createComponent(page)
        const userProfileFormFields = this.userProfileFormFields()
        if ('userProfileFormFields' in (componentRef.instance as object) && userProfileFormFields) {
          componentRef.setInput('userProfileFormFields', userProfileFormFields)
        }
        this.#onPageCreated(componentRef.instance as PageSlots)
      },
      { manualCleanup: true },
    )
  }

  /** Keycloak shows who is signing in once the username is known (e.g. OTP, passkey). */
  protected get showUsername(): boolean {
    const auth = this.kcContext.auth
    return !!auth?.showUsername && !auth.showResetCredentials
  }

  protected get message() {
    const { message, isAppInitiatedAction } = this.kcContext
    if (!this.displayMessage || !message) return undefined
    return message.type !== 'warning' || !isAppInitiatedAction ? message : undefined
  }

  protected tryAnotherWay(event: Event): void {
    event.preventDefault()
    const form = this.#document.getElementById('kc-select-try-another-way-form')
    if (form instanceof HTMLFormElement) form.requestSubmit()
  }

  #onPageCreated(page: PageSlots): void {
    this.displayInfo = !!page.displayInfo
    this.displayMessage = page.displayMessage ?? true
    this.description = page.description
    if (page.headerNode) this.headerNode = computed(() => page.headerNode?.())
    if (page.infoNode) this.infoNode = computed(() => page.infoNode?.())
    if (page.socialProvidersNode) this.socialProvidersNode = computed(() => page.socialProvidersNode?.())
    this.#title.setTitle(page.documentTitle ?? this.i18n.msgStr('loginTitle', this.i18n.msgStr('vsBrandName')))
    this.#cdr.markForCheck()
    this.#effectRef.destroy()
  }
}
