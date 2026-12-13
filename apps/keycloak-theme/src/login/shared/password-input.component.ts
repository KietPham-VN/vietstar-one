import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core'
import { LOGIN_I18N } from '@keycloakify/angular/login/tokens/i18n'
import type { I18n } from '../i18n'
import { IconComponent } from './icon.component'

/**
 * Password field with a show/hide toggle. The input keeps Keycloak's id and
 * name (it is a plain form control of the page's POST form); the toggle is a
 * real button that announces its state with aria-pressed.
 */
@Component({
  selector: 'vs-password-input',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  host: { class: 'vs-input-group' },
  template: `
    <input
      class="vs-input"
      [attr.id]="inputId()"
      [attr.name]="name()"
      [attr.autocomplete]="autocomplete()"
      [attr.aria-invalid]="invalid() || null"
      [attr.aria-describedby]="describedBy() || null"
      [attr.aria-required]="required() || null"
      [type]="visible() ? 'text' : 'password'"
      maxlength="1024"
    />
    <button
      type="button"
      class="vs-input-group__toggle"
      [attr.aria-label]="i18n.msgStr(visible() ? 'hidePassword' : 'showPassword')"
      [attr.aria-controls]="inputId()"
      [attr.aria-pressed]="visible()"
      (click)="visible.set(!visible())"
    >
      <vs-icon [name]="visible() ? 'eye-off' : 'eye'" />
    </button>
  `,
})
export class PasswordInputComponent {
  protected readonly i18n = inject<I18n>(LOGIN_I18N)
  readonly inputId = input.required<string>()
  readonly name = input.required<string>()
  readonly autocomplete = input<'current-password' | 'new-password'>('current-password')
  readonly invalid = input(false)
  readonly describedBy = input<string | undefined>(undefined)
  readonly required = input(false)
  protected readonly visible = signal(false)
}
