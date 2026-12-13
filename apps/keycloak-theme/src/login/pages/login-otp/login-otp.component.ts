import { ChangeDetectionStrategy, Component } from '@angular/core'
import { KcSanitizePipe } from '@keycloakify/angular/lib/pipes/kc-sanitize'
import { PageBase } from '../../shared/page'

/** One-time code from the authenticator app (login-otp.ftl). */
@Component({
  selector: 'vs-login-otp',
  templateUrl: 'login-otp.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [KcSanitizePipe],
})
export class LoginOtpComponent extends PageBase<'login-otp.ftl'> {
  protected readonly hasError = this.kcContext.messagesPerField.existsError('totp')
  override displayMessage = !this.hasError
  override description = this.i18n.msgStr('vsOtpDescription')
}
