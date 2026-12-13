import { ChangeDetectionStrategy, Component } from '@angular/core'
import { PageBase } from '../../shared/page'

/** RP-initiated logout confirmation (logout-confirm.ftl). */
@Component({
  selector: 'vs-logout-confirm',
  templateUrl: 'logout-confirm.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LogoutConfirmComponent extends PageBase<'logout-confirm.ftl'> {
  override description = this.i18n.msgStr('vsLogoutDescription')
}
