import { ChangeDetectionStrategy, Component, inject } from '@angular/core'
import { LOGIN_I18N } from '@keycloakify/angular/login/tokens/i18n'
import type { I18n } from '../i18n'

/** Product mark, as in the application: a flat Deep Forest Green tile with the initials, plus the product name. */
@Component({
  selector: 'vs-brand-mark',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="vs-brand">
      <span class="vs-brand__tile" aria-hidden="true">V1</span>
      <span class="vs-brand__text">
        <span class="vs-brand__name">{{ i18n.msgStr('vsBrandName') }}</span>
        <span class="vs-brand__tagline">{{ i18n.msgStr('vsBrandTagline') }}</span>
      </span>
    </span>
  `,
})
export class BrandMarkComponent {
  protected readonly i18n = inject<I18n>(LOGIN_I18N)
}
