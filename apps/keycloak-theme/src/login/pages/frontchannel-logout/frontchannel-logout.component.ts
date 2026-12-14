import { ChangeDetectionStrategy, Component, effect, signal } from '@angular/core'
import { KcSanitizePipe } from '@keycloakify/angular/lib/pipes/kc-sanitize'
import { PageBase } from '../../shared/page'

/**
 * Front-channel logout (frontchannel-logout.ftl): loads each client's logout
 * URL in a hidden frame, then follows the logout redirect, as Keycloak does.
 */
@Component({
  selector: 'vs-frontchannel-logout',
  templateUrl: 'frontchannel-logout.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [KcSanitizePipe],
})
export class FrontchannelLogoutComponent extends PageBase<'frontchannel-logout.ftl'> {
  override displayMessage = false
  protected readonly loaded = signal(0)

  constructor() {
    super()
    effect(() => {
      const { logoutRedirectUri, clients } = this.kcContext.logout
      if (logoutRedirectUri && this.loaded() === clients.length) window.location.replace(logoutRedirectUri)
    })
  }
}
