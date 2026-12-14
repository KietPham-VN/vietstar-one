import { ChangeDetectionStrategy, Component } from '@angular/core'
import { KcSanitizePipe } from '@keycloakify/angular/lib/pipes/kc-sanitize'
import { PageBase } from '../../shared/page'

/** Forgotten password: request the reset email (login-reset-password.ftl). */
@Component({
  selector: 'vs-login-reset-password',
  templateUrl: 'login-reset-password.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [KcSanitizePipe],
})
export class LoginResetPasswordComponent extends PageBase<'login-reset-password.ftl'> {
  protected readonly hasError = this.kcContext.messagesPerField.existsError('username')
  override displayMessage = !this.hasError
  override description = this.i18n.msgStr(this.kcContext.realm.duplicateEmailsAllowed ? 'emailInstructionUsername' : 'emailInstruction')

  protected get usernameLabel(): string {
    const { realm } = this.kcContext
    if (!realm.loginWithEmailAllowed) return this.i18n.msgStr('username')
    if (!realm.registrationEmailAsUsername) return this.i18n.msgStr('usernameOrEmail')
    return this.i18n.msgStr('email')
  }
}
