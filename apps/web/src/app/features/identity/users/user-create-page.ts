import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core'
import { form, FormField, maxLength, submit, validate } from '@angular/forms/signals'
import { Router, RouterLink } from '@angular/router'
import { UserService } from '@vietstar/api-client/identity/users'
import { NzAlertModule } from 'ng-zorro-antd/alert'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { emailError, requiredError, usernameError } from '../../../core/format/validation'
import { fingerprintOf, IdempotencyKey } from '../../../core/forms/idempotency'
import { TakenValue } from '../../../core/forms/taken-value'
import { askBeforeLeavingEntry } from '../../../core/forms/unsaved-changes'
import { injectMutation } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { injectListAddress } from '../../../core/routing/list-address'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { injectFocusMistake } from '../../../shared/ui/focus-mistake'
import { BackLink } from '../../../shared/ui/back-link'
import { describedBy, FormFieldFrame, shownError } from '../../../shared/ui/form-field'
import { PageHeader, Panel } from '../../../shared/ui/page-header'

const message = (text: string | undefined) => (text ? { kind: 'invalid', message: text } : undefined)

const loginOf = ({ username, email }: { username: string; email: string }) => `${username} ${email}`

@Component({
  selector: 'vs-user-create-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormField, RouterLink, NzAlertModule, NzButtonModule, NzInputModule, BackLink, ErrorAlert, FormFieldFrame, PageHeader, Panel],
  template: `
    <vs-back-link to="/admin/users" label="Người dùng" />
    <vs-page-header
      title="Thêm người dùng"
      description="Tài khoản mới ở trạng thái chờ kích hoạt. Người dùng sẽ nhận email để tự đặt mật khẩu."
    />
    <vs-panel title="Thông tin tài khoản" class="max-w-3xl">
      <form novalidate (submit)="$event.preventDefault(); save()">
        <fieldset class="min-w-0 space-y-4 p-4" [disabled]="model().submitting()">
          @if (create.error()) {
            <vs-error-alert [error]="create.error()" />
          }
          <div class="grid gap-4 sm:grid-cols-2">
            <vs-form-field label="Tên đăng nhập" for="new-username" [required]="true" [error]="errors.username()" [hint]="usernameHint">
              <input
                nz-input
                id="new-username"
                class="font-mono"
                autocomplete="off"
                autocapitalize="none"
                spellcheck="false"
                [formField]="model.username"
                [attr.aria-invalid]="!!errors.username()"
                [attr.aria-describedby]="describedBy('new-username', errors.username(), usernameHint)"
              />
            </vs-form-field>
            <vs-form-field label="Tên hiển thị" for="new-display-name" [required]="true" [error]="errors.displayName()">
              <input
                nz-input
                id="new-display-name"
                autocomplete="off"
                [formField]="model.displayName"
                [attr.aria-invalid]="!!errors.displayName()"
                [attr.aria-describedby]="describedBy('new-display-name', errors.displayName())"
              />
            </vs-form-field>
            <vs-form-field label="Email" for="new-email" [required]="true" [error]="errors.email()" class="sm:col-span-2">
              <input
                nz-input
                id="new-email"
                type="email"
                autocomplete="off"
                [formField]="model.email"
                [attr.aria-invalid]="!!errors.email()"
                [attr.aria-describedby]="describedBy('new-email', errors.email())"
              />
            </vs-form-field>
          </div>
          <nz-alert
            nzType="info"
            nzShowIcon
            nzMessage="Sau khi tạo, hệ thống gửi email kích hoạt để người dùng tự đặt mật khẩu. Vai trò và quyền được gán tại trang chi tiết người dùng."
          />
        </fieldset>
        <div class="flex justify-end gap-2 border-t border-border bg-surface-subtle px-4 py-3">
          <a nz-button [routerLink]="list()">Hủy</a>
          <button nz-button nzType="primary" type="submit" [nzLoading]="model().submitting()">Tạo người dùng</button>
        </div>
      </form>
    </vs-panel>
  `,
})
export class UserCreatePage {
  private readonly router = inject(Router)
  protected readonly list = injectListAddress(() => '/admin/users')
  private readonly queryClient = inject(QueryClient)
  private readonly idempotency = new IdempotencyKey()
  protected readonly create = injectMutation(UserService.method.createUser)
  protected readonly describedBy = describedBy
  protected readonly usernameHint = 'Chữ thường, chữ số, dấu chấm, gạch dưới, gạch ngang; 3–64 ký tự.'

  private readonly values = signal({ username: '', email: '', displayName: '' })
  protected readonly model = form(this.values, (path) => {
    maxLength(path.username, 64)
    validate(path.username, ({ value }) => message(usernameError(value())))
    validate(path.displayName, ({ value }) => message(requiredError(value())))
    validate(path.email, ({ value }) => message(emailError(value())))
  })
  private readonly entry = askBeforeLeavingEntry(this.values)
  private readonly focusMistake = injectFocusMistake()
  /** The server does not say which of the two, so both are looked at. */
  private readonly taken = new TakenValue(
    () => loginOf(this.values()),
    'Tên đăng nhập này hoặc email bên dưới đã được dùng. Kiểm tra cả hai.',
  )
  protected readonly errors = {
    username: () => shownError(this.model.username()) ?? this.taken.error(),
    displayName: () => shownError(this.model.displayName()),
    email: () => shownError(this.model.email()),
  }

  protected save(): void {
    void submit(this.model, async () => {
      const value = this.values()
      const input = { username: value.username.trim(), email: value.email.trim().toLowerCase(), displayName: value.displayName.trim() }
      let userId: string | undefined
      try {
        const res = await this.idempotency.run(fingerprintOf(input), (idempotencyKey) => this.create.mutate({ ...input, idempotencyKey }))
        userId = res.user?.id
      } catch {
        this.taken.settle(this.create, loginOf(value))
        return undefined
      }
      this.entry.saved(value)
      this.queryClient.invalidate(UserService)
      await (userId
        ? this.router.navigate(['/admin/users', userId], { queryParams: { created: true } })
        : this.router.navigate(['/admin/users']))
      return undefined
    }).then(this.focusMistake)
  }
}
