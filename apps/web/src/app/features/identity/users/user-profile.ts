import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core'
import { form, FormField, readonly, submit, validate } from '@angular/forms/signals'
import type { User } from '@vietstar/api-client/identity'
import { UserService } from '@vietstar/api-client/identity/users'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzMessageService } from 'ng-zorro-antd/message'
import { emailError, requiredError } from '../../../core/format/validation'
import { signalFormBaseline } from '../../../core/forms/edit-baseline'
import { TakenValue } from '../../../core/forms/taken-value'
import { askBeforeLeaving } from '../../../core/forms/unsaved-changes'
import { P } from '../../../core/identity/permissions'
import { injectMutation } from '../../../core/query/query'
import { CurrentUser } from '../../../core/session/current-user'
import { ChangedElsewhereAlert, ErrorAlert } from '../../../shared/ui/alerts'
import { injectFocusMistake } from '../../../shared/ui/focus-mistake'
import { DateTime, describedBy, FormFieldFrame, shownError } from '../../../shared/ui/form-field'
import { Panel } from '../../../shared/ui/page-header'
import { injectRefreshAccess } from '../shared/access'

const message = (text: string | undefined) => (text ? { kind: 'invalid', message: text } : undefined)

const valuesOf = ({ email, displayName }: User) => ({ email, displayName })

/** Profile tab: basic details form (optimistic concurrency) and account facts. */
@Component({
  selector: 'vs-user-profile',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormField, NzButtonModule, NzInputModule, ChangedElsewhereAlert, ErrorAlert, DateTime, FormFieldFrame, Panel],
  host: { class: 'grid gap-4 lg:grid-cols-[1fr_380px]' },
  template: `
    <vs-panel title="Thông tin cơ bản">
      <form novalidate (submit)="$event.preventDefault(); save()">
        <div class="grid gap-4 p-4 sm:grid-cols-2">
          @if (baseline.changedElsewhere()) {
            <vs-changed-elsewhere-alert class="sm:col-span-2" [baseline]="baseline" />
          }
          @if (update.error()) {
            <vs-error-alert class="sm:col-span-2" [error]="update.error()" />
          }
          <vs-form-field label="Tên hiển thị" for="edit-display-name" [required]="!readOnly()" [error]="errors.displayName()">
            <input
              nz-input
              id="edit-display-name"
              [formField]="model.displayName"
              [attr.aria-invalid]="!!errors.displayName()"
              [attr.aria-describedby]="describedBy('edit-display-name', errors.displayName())"
            />
          </vs-form-field>
          <vs-form-field label="Email" for="edit-email" [required]="!readOnly()" [error]="errors.email()">
            <input
              nz-input
              id="edit-email"
              type="email"
              [formField]="model.email"
              [attr.aria-invalid]="!!errors.email()"
              [attr.aria-describedby]="describedBy('edit-email', errors.email())"
            />
          </vs-form-field>
        </div>
        @if (!readOnly()) {
          <div class="flex justify-end border-t border-border px-4 py-3">
            <button nz-button nzType="primary" type="submit" [nzLoading]="model().submitting()" [disabled]="!model().dirty()">Lưu</button>
          </div>
        }
      </form>
    </vs-panel>
    <vs-panel title="Thông tin tài khoản">
      <dl class="grid gap-3 p-4">
        <div>
          <dt class="text-label-md text-muted">Tên đăng nhập</dt>
          <dd><code class="font-mono text-mono-sm">{{ user().username }}</code></dd>
        </div>
        <div>
          <dt class="text-label-md text-muted">Ngày tạo</dt>
          <dd><vs-date-time [value]="user().createdAt" /></dd>
        </div>
        <div>
          <dt class="text-label-md text-muted">Cập nhật lần cuối</dt>
          <dd><vs-date-time [value]="user().updatedAt" /></dd>
        </div>
      </dl>
    </vs-panel>
  `,
})
export class UserProfile {
  readonly user = input.required<User>()
  private readonly current = inject(CurrentUser)
  private readonly notify = inject(NzMessageService)
  private readonly refresh = injectRefreshAccess()
  protected readonly update = injectMutation(UserService.method.updateUser)
  protected readonly readOnly = computed(() => !this.current.can(P.usersUpdate))
  protected readonly describedBy = describedBy

  private readonly values = signal({ email: '', displayName: '' })
  protected readonly model = form(this.values, (path) => {
    readonly(path, { when: () => this.readOnly() })
    validate(path.displayName, ({ value }) => message(requiredError(value())))
    validate(path.email, ({ value }) => message(emailError(value())))
  })
  protected readonly baseline = signalFormBaseline(this.values, this.model)
  private readonly focusMistake = injectFocusMistake()
  private readonly emailTaken = new TakenValue(() => this.values().email, 'Email này đã được dùng cho một người dùng khác.')
  protected readonly errors = {
    displayName: () => shownError(this.model.displayName()),
    email: () => shownError(this.model.email()) ?? this.emailTaken.error(),
  }

  constructor() {
    askBeforeLeaving(this.baseline.dirty)
    effect(() => {
      const user = this.user()
      untracked(() => {
        this.baseline.sync(valuesOf(user), user.version)
      })
    })
  }

  protected save(): void {
    const expectedVersion = this.baseline.version()
    void submit(this.model, async () => {
      const value = this.values()
      try {
        // Optimistic concurrency: the server rejects the update with Aborted if
        // the user changed since these edits began (see EditBaseline).
        const { user } = await this.update.mutate({
          userId: this.user().id,
          expectedVersion,
          email: value.email.trim().toLowerCase(),
          displayName: value.displayName.trim(),
        })
        if (user) this.baseline.saved(valuesOf(user), user.version, value)
      } catch {
        return undefined
      } finally {
        this.emailTaken.settle(this.update, value.email)
      }
      this.notify.success('Đã lưu thay đổi.')
      this.refresh()
      return undefined
    }).then(this.focusMistake)
  }
}
