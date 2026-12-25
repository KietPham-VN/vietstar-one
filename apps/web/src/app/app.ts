import { isPlatformBrowser } from '@angular/common'
import { ChangeDetectionStrategy, Component, DestroyRef, inject, Injector, PLATFORM_ID } from '@angular/core'
import { RouterOutlet } from '@angular/router'
import { listenForSessionEvent } from './core/session/session-broadcast'
import { SessionExpiry } from './core/session/session-expiry'
import { RouteFeedback } from './shared/ui/route-feedback'

@Component({
  selector: 'vs-root',
  imports: [RouterOutlet, RouteFeedback],
  template: '<router-outlet /><vs-route-feedback />',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App {
  constructor() {
    if (!isPlatformBrowser(inject(PLATFORM_ID))) return
    // Another tab signed out on purpose: leave the staff pages here too.
    const injector = inject(Injector)
    inject(DestroyRef).onDestroy(
      listenForSessionEvent('signed-out', () => {
        injector.get(SessionExpiry).signedOutElsewhere()
      }),
    )
  }
}
