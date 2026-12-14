import { ChangeDetectionStrategy, Component } from '@angular/core'

/** Shown only when the bundle is opened outside Keycloak without a mock context. */
@Component({
  selector: 'kc-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<main class="vs-main"><p>Trang này chỉ hiển thị khi được Keycloak mở.</p></main>`,
})
export class NoContextComponent {}
