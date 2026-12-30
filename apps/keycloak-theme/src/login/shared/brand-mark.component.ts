import { ChangeDetectionStrategy, Component, inject } from '@angular/core'
import { LOGIN_I18N } from '@keycloakify/angular/login/tokens/i18n'
import type { I18n } from '../i18n'
import { IconComponent } from './icon.component'

/** Whose page asks for the password: the company's logo and the application's name; beside them, the way to the public website. */
@Component({
  selector: 'vs-brand-mark',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    <p class="vs-brand">
      <span class="vs-brand__logo" aria-hidden="true"></span>
      <span class="vs-brand__name">{{ i18n.msgStr('vsBrandName') }}</span>
    </p>
    <a class="vs-home" href="/">
      <vs-icon name="house" />
      {{ i18n.msgStr('vsHome') }}
    </a>
  `,
})
export class BrandMarkComponent {
  protected readonly i18n = inject<I18n>(LOGIN_I18N)
}
