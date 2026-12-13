import type { Type } from '@angular/core'
import { getDefaultPageComponent, type KcPage } from '@keycloakify/angular/login'
import { UserProfileFormFieldsComponent } from '@keycloakify/angular/login/components/user-profile-form-fields'
import { classes } from './classes'
import type { KcContext } from './KcContext'
import { TemplateComponent } from './template/template.component'

export { classes }
/** Keycloak's PatternFly CSS is never loaded; the theme's stylesheet styles every page. */
export const doUseDefaultCss = false
export const doMakeUserConfirmPassword = true

/**
 * Pages with Vietstar markup. Every other page (passkey, profile update,
 * registration, identity-provider linking, ...) is Keycloakify's default
 * component, rendered inside the Vietstar template with the theme's classes.
 */
const vietstarPages: Partial<Record<KcContext['pageId'], () => Promise<Type<unknown>>>> = {
  'login.ftl': () => import('./pages/login/login.component').then((m) => m.LoginComponent),
  'login-reset-password.ftl': () =>
    import('./pages/login-reset-password/login-reset-password.component').then((m) => m.LoginResetPasswordComponent),
  'login-update-password.ftl': () =>
    import('./pages/login-update-password/login-update-password.component').then((m) => m.LoginUpdatePasswordComponent),
  'login-verify-email.ftl': () =>
    import('./pages/login-verify-email/login-verify-email.component').then((m) => m.LoginVerifyEmailComponent),
  'info.ftl': () => import('./pages/info/info.component').then((m) => m.InfoComponent),
  'error.ftl': () => import('./pages/error/error.component').then((m) => m.ErrorComponent),
  'login-page-expired.ftl': () =>
    import('./pages/login-page-expired/login-page-expired.component').then((m) => m.LoginPageExpiredComponent),
  'logout-confirm.ftl': () => import('./pages/logout-confirm/logout-confirm.component').then((m) => m.LogoutConfirmComponent),
  'frontchannel-logout.ftl': () =>
    import('./pages/frontchannel-logout/frontchannel-logout.component').then((m) => m.FrontchannelLogoutComponent),
  'login-otp.ftl': () => import('./pages/login-otp/login-otp.component').then((m) => m.LoginOtpComponent),
  'login-config-totp.ftl': () => import('./pages/login-config-totp/login-config-totp.component').then((m) => m.LoginConfigTotpComponent),
  'select-authenticator.ftl': () =>
    import('./pages/select-authenticator/select-authenticator.component').then((m) => m.SelectAuthenticatorComponent),
  'terms.ftl': () => import('./pages/terms/terms.component').then((m) => m.TermsComponent),
}

export function hasVietstarPage(pageId: KcContext['pageId']): boolean {
  return pageId in vietstarPages
}

export async function getKcPage(pageId: KcContext['pageId']): Promise<KcPage> {
  const load = vietstarPages[pageId]
  return {
    PageComponent: load ? await load() : await getDefaultPageComponent(pageId),
    TemplateComponent,
    UserProfileFormFieldsComponent,
    doMakeUserConfirmPassword,
    doUseDefaultCss,
    classes,
  }
}
