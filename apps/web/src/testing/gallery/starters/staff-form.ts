// Starter: a staff form that creates a record. Copy it into features/<area>/, then change the service, the fields, the
// words and the links. For a form that edits a record, add the version and the "changed elsewhere" alert as
// features/identity/users/user-profile.ts does.
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core'
import { form, FormField, submit, validate } from '@angular/forms/signals'
import { Router, RouterLink } from '@angular/router'
import { Code } from '@connectrpc/connect'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzMessageService } from 'ng-zorro-antd/message'
import { CATEGORY_CODES, CATEGORY_LIST, type CategoryCode, categoryLabel, parsePrice, slugify } from '../../../app/core/catalog/catalog'
import { fingerprintOf, IdempotencyKey } from '../../../app/core/forms/idempotency'
import { requiredError } from '../../../app/core/format/validation'
import { injectMutation } from '../../../app/core/query/query'
import { QueryClient } from '../../../app/core/query/query-client'
import { ErrorAlert } from '../../../app/shared/ui/alerts'
import { describedBy, FormFieldFrame, shownError } from '../../../app/shared/ui/form-field'
import { PageHeader, Panel } from '../../../app/shared/ui/page-header'

/** A Signal Forms error from a message, or none. */
const invalid = (message: string | undefined) => (message ? { kind: 'invalid', message } : undefined)

@Component({
  selector: 'vs-staff-form-starter',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormField, RouterLink, NzButtonModule, NzInputModule, ErrorAlert, FormFieldFrame, PageHeader, Panel],
  template: `
    <vs-page-header title="Thêm sản phẩm" description="Sản phẩm mới là bản nháp, chưa hiển thị trên website." />
    <vs-panel title="Thông tin sản phẩm" class="max-w-3xl">
      <form novalidate (submit)="$event.preventDefault(); save()">
        <div class="space-y-section p-panel">
          @if (create.error()) {
            <vs-error-alert [error]="create.error()" [overrides]="overrides" />
          }
          <div class="grid gap-fields sm:grid-cols-2">
            <vs-form-field class="sm:col-span-2" label="Tên sản phẩm" for="product-name" [required]="true" [error]="errors.name()">
              <input
                nz-input
                id="product-name"
                autocomplete="off"
                [formField]="model.name"
                [attr.aria-invalid]="!!errors.name()"
                [attr.aria-describedby]="describedBy('product-name', errors.name())"
              />
            </vs-form-field>
            <vs-form-field label="Nhóm sản phẩm" for="product-category" [required]="true" [error]="errors.category()">
              <select
                id="product-category"
                class="vs-native-select w-full"
                [formField]="model.category"
                [attr.aria-invalid]="!!errors.category()"
                [attr.aria-describedby]="describedBy('product-category', errors.category())"
              >
                <option value="">Chọn nhóm</option>
                @for (code of categories; track code) {
                  <option [value]="code">{{ categoryText(codes[code]) }}</option>
                }
              </select>
            </vs-form-field>
            <!-- The unit is in the label, never typed; the hint says what an empty field means. -->
            <vs-form-field
              label="Giá tham khảo đã gồm thuế giá trị gia tăng (VND)"
              for="product-price"
              [error]="errors.price()"
              [hint]="priceHint"
            >
              <input
                nz-input
                id="product-price"
                inputmode="numeric"
                autocomplete="off"
                class="text-right tabular-nums"
                [formField]="model.price"
                [attr.aria-invalid]="!!errors.price()"
                [attr.aria-describedby]="describedBy('product-price', errors.price(), priceHint)"
              />
            </vs-form-field>
            <vs-form-field class="sm:col-span-2" label="Tóm tắt" for="product-summary" [error]="errors.summary()" [hint]="summaryHint">
              <textarea
                nz-input
                id="product-summary"
                rows="3"
                [formField]="model.summary"
                [attr.aria-invalid]="!!errors.summary()"
                [attr.aria-describedby]="describedBy('product-summary', errors.summary(), summaryHint)"
              ></textarea>
            </vs-form-field>
          </div>
        </div>
        <div class="flex justify-end gap-actions border-t border-border bg-surface-subtle px-panel py-bar">
          <a nz-button routerLink="/staff-list">Hủy</a>
          <button nz-button nzType="primary" type="submit" [nzLoading]="model().submitting()">Tạo sản phẩm</button>
        </div>
      </form>
    </vs-panel>
  `,
})
export class StaffFormStarter {
  private readonly router = inject(Router)
  private readonly queryClient = inject(QueryClient)
  private readonly notify = inject(NzMessageService)
  /** A retry of the same input after a lost answer creates nothing twice. */
  private readonly idempotency = new IdempotencyKey()
  protected readonly create = injectMutation(ProductService.method.createProduct)
  protected readonly overrides = { [Code.AlreadyExists]: 'Đã có sản phẩm cùng tên.' }

  protected readonly describedBy = describedBy
  protected readonly categories = CATEGORY_LIST
  protected readonly codes = CATEGORY_CODES
  protected readonly categoryText = categoryLabel
  protected readonly priceHint = 'Ví dụ 12.500.000. Để trống thì website ghi “Liên hệ báo giá”.'
  protected readonly summaryHint = 'Tối đa 300 ký tự.'

  private readonly values = signal<{ name: string; category: CategoryCode | ''; price: string; summary: string }>({
    name: '',
    category: '',
    price: '',
    summary: '',
  })
  protected readonly model = form(this.values, (path) => {
    validate(path.name, ({ value }) => invalid(requiredError(value())))
    validate(path.category, ({ value }) => invalid(value() ? undefined : 'Chọn nhóm sản phẩm.'))
    validate(path.price, ({ value }) => invalid(parsePrice(value()) === null ? 'Nhập số tiền là số nguyên, ví dụ 12.500.000.' : undefined))
    validate(path.summary, ({ value }) => invalid(value().trim().length > 300 ? 'Tối đa 300 ký tự.' : undefined))
  })
  protected readonly errors = {
    name: () => shownError(this.model.name()),
    category: () => shownError(this.model.category()),
    price: () => shownError(this.model.price()),
    summary: () => shownError(this.model.summary()),
  }

  protected save(): void {
    // Marks every field as touched, runs only when all are valid, and refuses a second submit while one runs.
    void submit(this.model, async () => {
      const { name, category, price, summary } = this.values()
      if (!category) return undefined
      const fields = {
        name: name.trim(),
        slug: slugify(name),
        category: CATEGORY_CODES[category],
        priceVnd: parsePrice(price) ?? undefined,
        summary: summary.trim(),
      }
      try {
        await this.idempotency.run(fingerprintOf(fields), (idempotencyKey) => this.create.mutate({ fields, idempotencyKey }))
      } catch {
        // The error alert shows the server's answer; the values stay for a retry.
        return undefined
      }
      this.queryClient.invalidate(ProductService)
      this.notify.success('Đã tạo sản phẩm.')
      await this.router.navigateByUrl('/staff-list')
      return undefined
    })
  }
}
