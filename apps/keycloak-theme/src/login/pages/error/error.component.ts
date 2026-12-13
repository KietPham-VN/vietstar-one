import { ChangeDetectionStrategy, Component } from '@angular/core'
import { KcSanitizePipe } from '@keycloakify/angular/lib/pipes/kc-sanitize'
import { PageBase } from '../../shared/page'

/** Keycloak error page (error.ftl). */
@Component({
  selector: 'vs-error',
  templateUrl: 'error.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [KcSanitizePipe],
})
export class ErrorComponent extends PageBase<'error.ftl'> {
  override displayMessage = false
}
