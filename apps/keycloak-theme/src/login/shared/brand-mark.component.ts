import { ChangeDetectionStrategy, Component, inject } from '@angular/core'
import { LOGIN_I18N } from '@keycloakify/angular/login/tokens/i18n'
import type { I18n } from '../i18n'
import { IconComponent } from './icon.component'

/** Return to the public website from the sign-in flow. */
@Component({
  selector: 'vs-brand-mark',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    <a class="vs-brand" href="/">
      <vs-icon name="house" />
      <span class="vs-brand__name">{{ i18n.msgStr('vsHome') }}</span>
    </a>
  `,
})
export class BrandMarkComponent {
  protected readonly i18n = inject<I18n>(LOGIN_I18N)
}
