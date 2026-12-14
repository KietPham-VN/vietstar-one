import { NgClass } from '@angular/common'
import { ChangeDetectionStrategy, Component, signal } from '@angular/core'
import { KcSanitizePipe } from '@keycloakify/angular/lib/pipes/kc-sanitize'
import { PageBase } from '../../shared/page'
import { PasswordInputComponent } from '../../shared/password-input.component'

/** Sign-in with username (or email) and password: Keycloak's login.ftl form, Vietstar presentation. */
@Component({
  selector: 'vs-login',
  templateUrl: 'login.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [KcSanitizePipe, NgClass, PasswordInputComponent],
})
export class LoginComponent extends PageBase<'login.ftl'> {
  protected readonly submitting = signal(false)
  protected readonly hasCredentialError = this.kcContext.messagesPerField.existsError('username', 'password')

  override displayInfo =
    !!this.kcContext.realm.password && !!this.kcContext.realm.registrationAllowed && !this.kcContext.registrationDisabled
  // The credential error is shown under the field it belongs to, not twice.
  override displayMessage = !this.hasCredentialError

  protected get usernameLabel(): string {
    const { realm } = this.kcContext
    if (!realm.loginWithEmailAllowed) return this.i18n.msgStr('username')
    if (!realm.registrationEmailAsUsername) return this.i18n.msgStr('usernameOrEmail')
    return this.i18n.msgStr('email')
  }
}
