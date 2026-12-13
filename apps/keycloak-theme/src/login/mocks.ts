import { createGetKcContextMock } from 'keycloakify/login/KcContext'
import { kcEnvDefaults, themeNames } from '../kc.gen'
import messages from './i18n/messages_vi'
import type { KcContext, KcContextExtension, KcContextExtensionPerPage } from './KcContext'

/*
 * Keycloakify mock contexts for development (`task theme:dev`) and the unit
 * tests. Never imported by the production bundle (see src/dev/). Messages
 * that Keycloak renders on the server are taken from the Vietnamese bundle,
 * as Keycloak would with the realm locale `vi`.
 */

const kcContextExtension: KcContextExtension = { themeName: themeNames[0], properties: { ...kcEnvDefaults } }
const kcContextExtensionPerPage: KcContextExtensionPerPage = { 'login-verify-email.ftl': {} }

const { getKcContextMock } = createGetKcContextMock({
  kcContextExtension,
  kcContextExtensionPerPage,
  overrides: {
    realm: {
      name: 'vietstar',
      displayName: 'Vietstar One',
      displayNameHtml: 'Vietstar One',
      internationalizationEnabled: true,
    },
    client: { clientId: 'vietstar-web' },
  },
  overridesPerPage: {
    'login.ftl': {
      realm: { password: true, loginWithEmailAllowed: true, resetPasswordAllowed: true, rememberMe: false, registrationAllowed: false },
      social: { providers: [] },
    },
    'login-reset-password.ftl': { realm: { loginWithEmailAllowed: true, duplicateEmailsAllowed: false } },
  },
})

type FieldErrors = Partial<Record<string, string>>

/** Keycloak's messagesPerField for the given field errors. */
function fieldErrors(errors: FieldErrors): KcContext['messagesPerField'] {
  const get = (field: string) => errors[field] ?? ''
  const existsError = (...fields: string[]) => fields.some((field) => get(field) !== '')
  return {
    get,
    existsError,
    exists: (field: string) => get(field) !== '',
    printIfExists: <T>(field: string, text: T) => (get(field) !== '' ? text : undefined),
    getFirstError: (...fields: string[]) => fields.map(get).find((message) => message !== '') ?? '',
  }
}

const vi = (key: keyof typeof messages) => messages[key]

type Variant = { pageId: KcContext['pageId']; variant: string; build: () => KcContext }

/* eslint-disable @typescript-eslint/no-explicit-any -- partial overrides of Keycloakify's mock types */
const variants: Variant[] = [
  { pageId: 'login.ftl', variant: 'default', build: () => getKcContextMock({ pageId: 'login.ftl' }) },
  {
    pageId: 'login.ftl',
    variant: 'invalid',
    build: () => ({
      ...getKcContextMock({ pageId: 'login.ftl', overrides: { login: { username: 'nhanvien01' } } }),
      messagesPerField: fieldErrors({ username: vi('invalidUserMessage') }),
      message: { type: 'error', summary: vi('invalidUserMessage') },
    }),
  },
  {
    pageId: 'login.ftl',
    variant: 'locked',
    build: () =>
      getKcContextMock({
        pageId: 'login.ftl',
        overrides: { message: { type: 'error', summary: vi('accountTemporarilyDisabledMessage') } },
      }),
  },
  {
    pageId: 'login.ftl',
    variant: 'disabled',
    build: () =>
      getKcContextMock({ pageId: 'login.ftl', overrides: { message: { type: 'error', summary: vi('accountDisabledMessage') } } }),
  },
  {
    pageId: 'login.ftl',
    variant: 'session-expired',
    build: () => getKcContextMock({ pageId: 'login.ftl', overrides: { message: { type: 'warning', summary: vi('loginTimeout') } } }),
  },
  { pageId: 'login-reset-password.ftl', variant: 'default', build: () => getKcContextMock({ pageId: 'login-reset-password.ftl' }) },
  {
    pageId: 'login-reset-password.ftl',
    variant: 'error',
    build: () => ({
      ...getKcContextMock({ pageId: 'login-reset-password.ftl' }),
      messagesPerField: fieldErrors({ username: vi('missingUsernameMessage') }),
    }),
  },
  {
    pageId: 'login-update-password.ftl',
    variant: 'default',
    build: () =>
      getKcContextMock({
        pageId: 'login-update-password.ftl',
        overrides: { message: { type: 'warning', summary: vi('updatePasswordMessage') } },
      }),
  },
  {
    pageId: 'login-update-password.ftl',
    variant: 'app-initiated',
    build: () => getKcContextMock({ pageId: 'login-update-password.ftl', overrides: { isAppInitiatedAction: true } }),
  },
  {
    pageId: 'login-update-password.ftl',
    variant: 'mismatch',
    build: () => ({
      ...getKcContextMock({ pageId: 'login-update-password.ftl' }),
      messagesPerField: fieldErrors({ 'password-confirm': vi('notMatchPasswordMessage') }),
    }),
  },
  {
    pageId: 'login-verify-email.ftl',
    variant: 'default',
    build: () =>
      getKcContextMock({
        pageId: 'login-verify-email.ftl',
        overrides: { verifyEmail: 'nhanvien01@example.com', user: { email: 'nhanvien01@example.com' } } as any,
      }),
  },
  {
    pageId: 'login-verify-email.ftl',
    variant: 'app-initiated',
    build: () =>
      getKcContextMock({
        pageId: 'login-verify-email.ftl',
        overrides: { isAppInitiatedAction: true, user: { email: 'nhanvien01@example.com' } } as any,
      }),
  },
  {
    pageId: 'info.ftl',
    variant: 'default',
    build: () =>
      getKcContextMock({
        pageId: 'info.ftl',
        overrides: { messageHeader: undefined, actionUri: undefined, message: { type: 'info', summary: vi('emailSentMessage') } },
      }),
  },
  {
    pageId: 'info.ftl',
    variant: 'required-actions',
    build: () =>
      getKcContextMock({
        pageId: 'info.ftl',
        overrides: {
          messageHeader: undefined,
          requiredActions: ['UPDATE_PASSWORD', 'VERIFY_EMAIL'],
          message: { type: 'info', summary: vi('verifyEmailMessage') },
        } as any,
      }),
  },
  {
    pageId: 'error.ftl',
    variant: 'default',
    build: () => getKcContextMock({ pageId: 'error.ftl', overrides: { message: { type: 'error', summary: vi('expiredActionMessage') } } }),
  },
  { pageId: 'login-page-expired.ftl', variant: 'default', build: () => getKcContextMock({ pageId: 'login-page-expired.ftl' }) },
  {
    pageId: 'logout-confirm.ftl',
    variant: 'default',
    build: () => getKcContextMock({ pageId: 'logout-confirm.ftl', overrides: { url: { logoutConfirmAction: '#' } } }),
  },
  {
    pageId: 'login-otp.ftl',
    variant: 'default',
    build: () =>
      getKcContextMock({
        pageId: 'login-otp.ftl',
        overrides: {
          otpLogin: { userOtpCredentials: [{ id: 'otp-1', userLabel: 'Điện thoại công việc' }], selectedCredentialId: 'otp-1' },
          auth: { showUsername: true, attemptedUsername: 'nhanvien01', showTryAnotherWayLink: true },
        } as any,
      }),
  },
  {
    pageId: 'login-otp.ftl',
    variant: 'invalid',
    build: () => ({
      ...getKcContextMock({
        pageId: 'login-otp.ftl',
        overrides: {
          otpLogin: {
            userOtpCredentials: [
              { id: 'otp-1', userLabel: 'Điện thoại công việc' },
              { id: 'otp-2', userLabel: 'Máy tính bảng' },
            ],
            selectedCredentialId: 'otp-1',
          },
        } as any,
      }),
      messagesPerField: fieldErrors({ totp: vi('invalidTotpMessage') }),
    }),
  },
  { pageId: 'login-config-totp.ftl', variant: 'default', build: () => getKcContextMock({ pageId: 'login-config-totp.ftl' }) },
  {
    pageId: 'login-config-totp.ftl',
    variant: 'manual',
    build: () => getKcContextMock({ pageId: 'login-config-totp.ftl', overrides: { mode: 'manual', isAppInitiatedAction: true } }),
  },
  {
    pageId: 'select-authenticator.ftl',
    variant: 'default',
    build: () =>
      getKcContextMock({
        pageId: 'select-authenticator.ftl',
        overrides: {
          auth: {
            authenticationSelections: [
              {
                authExecId: 'exec-otp',
                displayName: 'otp-display-name',
                helpText: 'otp-help-text',
                iconCssClass: 'kcAuthenticatorOTPClass',
              },
              {
                authExecId: 'exec-webauthn',
                displayName: 'webauthn-display-name',
                helpText: 'webauthn-help-text',
                iconCssClass: 'kcAuthenticatorWebAuthnClass',
              },
            ],
          },
        } as any,
      }),
  },
  {
    pageId: 'webauthn-authenticate.ftl',
    variant: 'default',
    build: () => getKcContextMock({ pageId: 'webauthn-authenticate.ftl', overrides: { realm: { registrationAllowed: false } } }),
  },
  { pageId: 'webauthn-register.ftl', variant: 'default', build: () => getKcContextMock({ pageId: 'webauthn-register.ftl' }) },
  {
    pageId: 'login-update-profile.ftl',
    variant: 'default',
    build: () =>
      getKcContextMock({
        pageId: 'login-update-profile.ftl',
        overrides: { message: { type: 'warning', summary: vi('updateProfileMessage') } },
      }),
  },
  { pageId: 'terms.ftl', variant: 'default', build: () => getKcContextMock({ pageId: 'terms.ftl' }) },
  {
    pageId: 'frontchannel-logout.ftl',
    variant: 'default',
    build: () =>
      getKcContextMock({
        pageId: 'frontchannel-logout.ftl',
        overrides: {
          logout: { clients: [{ name: 'Vietstar One', frontChannelLogoutUrl: 'about:blank' }], logoutRedirectUri: undefined },
        } as any,
      }),
  },
]
/* eslint-enable @typescript-eslint/no-explicit-any */

export const mockPages: ReadonlyArray<{ pageId: KcContext['pageId']; variant: string }> = variants.map(({ pageId, variant }) => ({
  pageId,
  variant,
}))

export function getMockContext(pageId: KcContext['pageId'], variant = 'default'): KcContext {
  const entry = variants.find((candidate) => candidate.pageId === pageId && candidate.variant === variant)
  if (entry === undefined) throw new Error(`No mock for ${pageId} (${variant})`)
  return entry.build()
}
