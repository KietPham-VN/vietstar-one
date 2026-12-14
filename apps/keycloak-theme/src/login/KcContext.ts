import type { ExtendKcContext } from 'keycloakify/login'
import type { KcEnvName, ThemeName } from '../kc.gen'

export type KcContextExtension = {
  themeName: ThemeName
  properties: Record<KcEnvName, string> & {}
}

/*
 * Values Keycloak 26.8 passes to a page that Keycloakify 11.16.4 does not type
 * yet. Keycloakify serializes the whole FreeMarker data model, so they are in
 * the context at runtime.
 */
export type KcContextExtensionPerPage = {
  'login-verify-email.ftl': {
    /** Set once the verification email was sent (Keycloak 26.8 base login-verify-email.ftl). */
    verifyEmail?: string
  }
}

export type KcContext = ExtendKcContext<KcContextExtension, KcContextExtensionPerPage>
