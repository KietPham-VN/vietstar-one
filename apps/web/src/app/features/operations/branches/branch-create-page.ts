import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core'
import { form, FormField, submit, validate } from '@angular/forms/signals'
import { Router, RouterLink } from '@angular/router'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzMessageService } from 'ng-zorro-antd/message'
import { fingerprintOf, IdempotencyKey } from '../../../core/forms/idempotency'
import { TakenValue } from '../../../core/forms/taken-value'
import { askBeforeLeavingEntry } from '../../../core/forms/unsaved-changes'
import { injectMutation } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { canOpenStaffPath } from '../../../core/routing/staff-routes'
import { CurrentUser } from '../../../core/session/current-user'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { injectFocusMistake } from '../../../shared/ui/focus-mistake'
import { BackLink } from '../../../shared/ui/back-link'
import { describedBy, FormFieldFrame, shownError } from '../../../shared/ui/form-field'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { invalid, textError } from '../shared/validation'

const CODE_PATTERN = /^[A-Z0-9]{2,10}$/

/** Creates a branch (CreateBranch). Its business date is always Vietnam time in 06.1. */
@Component({
  selector: 'vs-branch-create-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormField, RouterLink, NzButtonModule, NzInputModule, BackLink, ErrorAlert, FormFieldFrame, PageHeader, Panel],
  template: `
    <vs-back-link [to]="back()" [label]="back() === '/dashboard' ? 'Tổng quan' : 'Chi nhánh'" />
    <vs-page-header title="Thêm chi nhánh" description="Chi nhánh mới bán hàng theo giờ Việt Nam." />
    <vs-panel title="Thông tin chi nhánh" class="max-w-3xl">
      <form novalidate (submit)="$event.preventDefault(); save()">
        <fieldset class="min-w-0 space-y-4 p-4" [disabled]="model().submitting()">
          @if (create.error()) {
            <vs-error-alert [error]="create.error()" />
          }
          <div class="grid gap-4 sm:grid-cols-2">
            <vs-form-field label="Mã chi nhánh" for="branch-code" [required]="true" [error]="errors.code()" [hint]="codeHint">
              <input
                nz-input
                id="branch-code"
                class="font-mono uppercase"
                autocomplete="off"
                autocapitalize="characters"
                spellcheck="false"
                [formField]="model.code"
                [attr.aria-invalid]="!!errors.code()"
                [attr.aria-describedby]="describedBy('branch-code', errors.code(), codeHint)"
              />
            </vs-form-field>
            <vs-form-field label="Tên chi nhánh" for="branch-name" [required]="true" [error]="errors.name()">
              <input
                nz-input
                id="branch-name"
                autocomplete="off"
                [formField]="model.name"
                [attr.aria-invalid]="!!errors.name()"
                [attr.aria-describedby]="describedBy('branch-name', errors.name())"
              />
            </vs-form-field>
            <vs-form-field label="Địa chỉ" for="branch-address" [required]="true" [error]="errors.address()" class="sm:col-span-2">
              <input
                nz-input
                id="branch-address"
                autocomplete="off"
                [formField]="model.address"
                [attr.aria-invalid]="!!errors.address()"
                [attr.aria-describedby]="describedBy('branch-address', errors.address())"
              />
            </vs-form-field>
          </div>
          <p class="text-body-sm text-muted">Ngày kinh doanh của mọi đơn và ca tính theo giờ Việt Nam.</p>
        </fieldset>
        <div class="flex justify-end gap-2 border-t border-border bg-surface-subtle px-4 py-3">
          <a nz-button [routerLink]="back()">Hủy</a>
          <button nz-button nzType="primary" type="submit" [nzLoading]="model().submitting()">Tạo chi nhánh</button>
        </div>
      </form>
    </vs-panel>
  `,
})
export class BranchCreatePage {
  private readonly router = inject(Router)
  private readonly queryClient = inject(QueryClient)
  private readonly notify = inject(NzMessageService)
  private readonly currentUser = inject(CurrentUser)
  private readonly idempotency = new IdempotencyKey()
  private readonly canOpen = (path: string) => canOpenStaffPath(path, (code) => this.currentUser.can(code))
  /** The branch list, or the dashboard for a user who may create branches but not list them. */
  protected readonly back = computed(() => (this.canOpen('/operations/branches') ? '/operations/branches' : '/dashboard'))
  protected readonly create = injectMutation(BranchService.method.createBranch)
  protected readonly describedBy = describedBy
  protected readonly codeHint = 'Từ 2 đến 10 chữ in hoa hoặc chữ số, ví dụ Q1. Không đổi được sau khi tạo.'

  private readonly values = signal({ code: '', name: '', address: '' })
  protected readonly model = form(this.values, (path) => {
    validate(path.code, ({ value }) =>
      invalid(CODE_PATTERN.test(value().trim().toUpperCase()) ? undefined : 'Nhập 2–10 chữ in hoa hoặc chữ số.'),
    )
    validate(path.name, ({ value }) => invalid(textError(value(), 100)))
    validate(path.address, ({ value }) => invalid(textError(value(), 300)))
  })
  private readonly entry = askBeforeLeavingEntry(this.values)
  private readonly focusMistake = injectFocusMistake()
  private readonly codeTaken = new TakenValue(() => this.values().code, 'Mã chi nhánh này đã được dùng.')
  protected readonly errors = {
    code: () => shownError(this.model.code()) ?? this.codeTaken.error(),
    name: () => shownError(this.model.name()),
    address: () => shownError(this.model.address()),
  }

  protected save(): void {
    void submit(this.model, async () => {
      const value = this.values()
      const input = { code: value.code.trim().toUpperCase(), name: value.name.trim(), address: value.address.trim() }
      try {
        await this.idempotency.run(fingerprintOf(input), (idempotencyKey) => this.create.mutate({ ...input, idempotencyKey }))
      } catch {
        this.codeTaken.settle(this.create, value.code)
        return undefined
      }
      this.entry.saved(value)
      this.queryClient.invalidate(BranchService)
      this.notify.success('Đã tạo chi nhánh.')
      const created = `/operations/branches/${input.code}`
      await this.router.navigateByUrl(this.canOpen(created) ? created : this.back())
      return undefined
    }).then(this.focusMistake)
  }
}
