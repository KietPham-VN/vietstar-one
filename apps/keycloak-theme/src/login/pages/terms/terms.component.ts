import { ChangeDetectionStrategy, Component } from '@angular/core'
import { KcSanitizePipe } from '@keycloakify/angular/lib/pipes/kc-sanitize'
import { PageBase } from '../../shared/page'

/** Terms and conditions required action (terms.ftl); the text is the realm's `termsText` message. */
@Component({
  selector: 'vs-terms',
  templateUrl: 'terms.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [KcSanitizePipe],
})
export class TermsComponent extends PageBase<'terms.ftl'> {
  override displayMessage = false
  override description = this.i18n.msgStr('vsTermsDescription')
}
