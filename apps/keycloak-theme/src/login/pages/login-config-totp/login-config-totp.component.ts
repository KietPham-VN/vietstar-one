import { ChangeDetectionStrategy, Component } from '@angular/core'
import { KcSanitizePipe } from '@keycloakify/angular/lib/pipes/kc-sanitize'
import { PageBase } from '../../shared/page'

/** Authenticator app setup, the CONFIGURE_TOTP required action (login-config-totp.ftl). */
@Component({
  selector: 'vs-login-config-totp',
  templateUrl: 'login-config-totp.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [KcSanitizePipe],
})
export class LoginConfigTotpComponent extends PageBase<'login-config-totp.ftl'> {
  protected readonly totpError = this.kcContext.messagesPerField.existsError('totp')
  protected readonly labelError = this.kcContext.messagesPerField.existsError('userLabel')
  override displayMessage = !this.kcContext.messagesPerField.existsError('totp', 'userLabel')
  override description = this.i18n.msgStr('loginTotpIntro')
}
