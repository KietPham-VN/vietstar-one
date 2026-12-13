import { ChangeDetectionStrategy, Component } from '@angular/core'
import { KcSanitizePipe } from '@keycloakify/angular/lib/pipes/kc-sanitize'
import { PageBase } from '../../shared/page'
import { PasswordInputComponent } from '../../shared/password-input.component'

/**
 * Set a new password (login-update-password.ftl): the UPDATE_PASSWORD required
 * action, the reset-password link and the application-initiated change, which
 * also offers Cancel (`cancel-aia`).
 */
@Component({
  selector: 'vs-login-update-password',
  templateUrl: 'login-update-password.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [KcSanitizePipe, PasswordInputComponent],
})
export class LoginUpdatePasswordComponent extends PageBase<'login-update-password.ftl'> {
  protected readonly passwordError = this.kcContext.messagesPerField.existsError('password')
  protected readonly confirmError = this.kcContext.messagesPerField.existsError('password-confirm')
  override displayMessage = !this.kcContext.messagesPerField.existsError('password', 'password-confirm')
  override description = this.i18n.msgStr('vsUpdatePasswordDescription')
}
