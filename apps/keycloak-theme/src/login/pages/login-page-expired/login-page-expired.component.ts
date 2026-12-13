import { ChangeDetectionStrategy, Component } from '@angular/core'
import { PageBase } from '../../shared/page'

/** Authentication session expired (login-page-expired.ftl): restart or continue the flow. */
@Component({
  selector: 'vs-login-page-expired',
  templateUrl: 'login-page-expired.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LoginPageExpiredComponent extends PageBase<'login-page-expired.ftl'> {
  override displayMessage = false
  override description = this.i18n.msgStr('vsPageExpiredDescription')
}
