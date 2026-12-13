import { ChangeDetectionStrategy, Component } from '@angular/core'
import { KcSanitizePipe } from '@keycloakify/angular/lib/pipes/kc-sanitize'
import { PageBase } from '../../shared/page'

/** Keycloak information page (info.ftl): account updated, email sent, required actions, ... */
@Component({
  selector: 'vs-info',
  templateUrl: 'info.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [KcSanitizePipe],
})
export class InfoComponent extends PageBase<'info.ftl'> {
  override displayMessage = false

  protected get title(): string {
    return this.kcContext.messageHeader ?? this.i18n.msgStr('vsInfoTitle')
  }

  protected get requiredActions(): string | undefined {
    const actions = this.kcContext.requiredActions
    if (!actions?.length) return undefined
    return actions.map((action) => this.i18n.advancedMsgStr(`requiredAction.${action}`)).join(', ')
  }
}
