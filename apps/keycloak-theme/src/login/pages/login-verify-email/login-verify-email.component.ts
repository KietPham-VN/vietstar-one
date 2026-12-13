import { ChangeDetectionStrategy, Component } from '@angular/core'
import { PageBase } from '../../shared/page'

/**
 * Email verification (login-verify-email.ftl, Keycloak 26.8): the required
 * action shows that the email was sent and lets the user resend it; when the
 * application initiated it, the user sends the email or cancels.
 */
@Component({
  selector: 'vs-login-verify-email',
  templateUrl: 'login-verify-email.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LoginVerifyEmailComponent extends PageBase<'login-verify-email.ftl'> {
  override displayInfo = !this.kcContext.isAppInitiatedAction

  protected get instruction(): string {
    // Same choice as Keycloak 26.8's base login-verify-email.ftl.
    const { verifyEmail, user } = this.kcContext
    return verifyEmail !== undefined
      ? this.i18n.msgStr('emailVerifyInstruction1', verifyEmail)
      : this.i18n.msgStr('emailVerifyInstruction4', user?.email ?? '')
  }
}
