import { ChangeDetectionStrategy, Component } from '@angular/core'
import { IconComponent } from '../../shared/icon.component'
import { PageBase } from '../../shared/page'

/** Choose another way to sign in (select-authenticator.ftl). */
@Component({
  selector: 'vs-select-authenticator',
  templateUrl: 'select-authenticator.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
})
export class SelectAuthenticatorComponent extends PageBase<'select-authenticator.ftl'> {
  override description = this.i18n.msgStr('vsSelectAuthenticatorDescription')
}
