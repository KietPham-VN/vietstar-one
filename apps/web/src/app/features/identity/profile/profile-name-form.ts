import { ChangeDetectionStrategy, Component, effect, inject, input, output, signal, untracked } from '@angular/core'
import { form, FormField, maxLength, submit, validate } from '@angular/forms/signals'
import type { User } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzMessageService } from 'ng-zorro-antd/message'
import { requiredError } from '../../../core/format/validation'
import { signalFormBaseline } from '../../../core/forms/edit-baseline'
import { askBeforeLeaving } from '../../../core/forms/unsaved-changes'
import { injectMutation } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { ChangedElsewhereAlert, ErrorAlert } from '../../../shared/ui/alerts'
import { injectFocusMistake } from '../../../shared/ui/focus-mistake'
import { describedBy, FormFieldFrame, shownError } from '../../../shared/ui/form-field'

/** The server's limit (identity `DisplayName`). */
const DISPLAY_NAME_MAX = 200

/**
 * Edits the signed-in user's own display name (AuthService.UpdateMyProfile, no
 * permission needed). The email address is not here: changing it needs a
 * verified address, which only the administrators' form or a later verified
 * flow through Keycloak provides.
 */
@Component({
  selector: 'vs-profile-name-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormField, NzButtonModule, NzInputModule, ChangedElsewhereAlert, ErrorAlert, FormFieldFrame],
  host: { class: 'block' },
  template: `
    <form novalidate class="space-y-3" (submit)="$event.preventDefault(); save()">
      @if (baseline.changedElsewhere()) {
        <vs-changed-elsewhere-alert [baseline]="baseline" />
      }
      @if (update.error()) {
        <vs-error-alert [error]="update.error()" />
      }
      <vs-form-field label="Tên hiển thị" for="profile-display-name" [required]="true" [error]="error()">
        <input
          nz-input
          id="profile-display-name"
          autocomplete="name"
          [formField]="model.displayName"
          [attr.aria-invalid]="!!error()"
          [attr.aria-describedby]="describedBy('profile-display-name', error())"
        />
      </vs-form-field>
      <div class="flex justify-end gap-2">
        <button nz-button type="button" (click)="closed.emit(false)">Hủy</button>
        <button nz-button nzType="primary" type="submit" [nzLoading]="model().submitting()" [disabled]="!model().dirty()">Lưu</button>
      </div>
    </form>
  `,
})
export class ProfileNameForm {
  readonly user = input.required<User>()
  /** The form is done: true after a save, false when cancelled. */
  readonly closed = output<boolean>()

  private readonly queries = inject(QueryClient)
  private readonly notify = inject(NzMessageService)
  private readonly focusMistake = injectFocusMistake()
  protected readonly update = injectMutation(AuthService.method.updateMyProfile)
  protected readonly describedBy = describedBy

  private readonly values = signal({ displayName: '' })
  protected readonly model = form(this.values, (path) => {
    validate(path.displayName, ({ value }) => {
      const text = requiredError(value())
      return text ? { kind: 'invalid', message: text } : undefined
    })
    maxLength(path.displayName, DISPLAY_NAME_MAX, { message: `Tên hiển thị tối đa ${String(DISPLAY_NAME_MAX)} ký tự.` })
  })
  protected readonly baseline = signalFormBaseline(this.values, this.model)
  protected readonly error = () => shownError(this.model.displayName())

  constructor() {
    askBeforeLeaving(this.baseline.dirty)
    effect(() => {
      const user = this.user()
      untracked(() => {
        this.baseline.sync({ displayName: user.displayName }, user.version)
      })
    })
  }

  protected save(): void {
    const expectedVersion = this.baseline.version()
    void submit(this.model, async () => {
      try {
        // The server refuses the save as a conflict when the account changed
        // since the edit began (see EditBaseline).
        await this.update.mutate({ expectedVersion, displayName: this.values().displayName.trim() })
      } catch {
        return undefined
      }
      this.notify.success('Đã lưu tên hiển thị.')
      this.queries.invalidate(AuthService)
      this.closed.emit(true)
      return undefined
    }).then(this.focusMistake)
  }
}
