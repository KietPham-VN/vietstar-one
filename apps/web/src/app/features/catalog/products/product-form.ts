import { ChangeDetectionStrategy, Component, computed, effect, input, signal, untracked } from '@angular/core'
import { applyEach, disabled, form, FormField, maxLength, submit, validate } from '@angular/forms/signals'
import type { DescMessage } from '@bufbuild/protobuf'
import { LucidePlus, LucideTrash } from '@lucide/angular'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import type { Product } from '@vietstar/api-client/catalog'
import { CATEGORY_LABELS, CONDITION_LABELS } from '../../../core/catalog/catalog-codes'
import { CATEGORY_LIST, CONDITION_LIST, slugify } from '../../../core/catalog/catalog'
import { signalFormBaseline } from '../../../core/forms/edit-baseline'
import { TakenValue } from '../../../core/forms/taken-value'
import { askBeforeLeaving } from '../../../core/forms/unsaved-changes'
import type { MutationRef } from '../../../core/query/query'
import { ChangedElsewhereAlert, ErrorAlert } from '../../../shared/ui/alerts'
import { injectFocusMistake } from '../../../shared/ui/focus-mistake'
import { describedBy, FormFieldFrame, shownError } from '../../../shared/ui/form-field'
import { Hint } from '../../../shared/ui/hint'
import { Panel } from '../../../shared/ui/page-header'
import { EMPTY_PRODUCT, MAX_SPECIFICATIONS, type ProductFormValues, productValues } from './product-form-values'
import {
  choiceError,
  lengthError,
  PRODUCT_LIMITS,
  priceError,
  slugError,
  specificationProblem,
  specificationsError,
} from './product-validation'

const message = (text: string | undefined) => (text ? { kind: 'invalid', message: text } : undefined)

/** Product details form, validated with the server's rules (product-validation.ts). */
@Component({
  selector: 'vs-product-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormField,
    LucidePlus,
    LucideTrash,
    NzButtonModule,
    NzInputModule,
    ChangedElsewhereAlert,
    ErrorAlert,
    FormFieldFrame,
    Hint,
    Panel,
  ],
  template: `
    <form novalidate class="block space-y-4" (submit)="$event.preventDefault(); submitForm()">
      @if (command().error()) {
        <vs-error-alert [error]="command().error()" />
      }
      <vs-changed-elsewhere-alert [baseline]="baseline" />
      <vs-panel title="Thông tin">
        <div class="grid gap-4 p-4 sm:grid-cols-2">
          <vs-form-field label="Tên sản phẩm" for="product-name" [required]="true" [error]="err.name()">
            <input
              nz-input
              #nameInput
              id="product-name"
              [formField]="model.name"
              (input)="nameChanged(nameInput.value)"
              [attr.aria-invalid]="!!err.name()"
              [attr.aria-describedby]="describedBy('product-name', err.name())"
            />
          </vs-form-field>
          <vs-form-field label="Địa chỉ trang" for="product-slug" [required]="true" [error]="err.slug()" [hint]="slugHint">
            <input
              nz-input
              id="product-slug"
              class="font-mono"
              autocapitalize="none"
              spellcheck="false"
              [formField]="model.slug"
              (input)="slugEdited = true"
              [attr.aria-invalid]="!!err.slug()"
              [attr.aria-describedby]="describedBy('product-slug', err.slug(), slugHint)"
            />
          </vs-form-field>
          <vs-form-field label="Thương hiệu" for="product-brand" [error]="err.brand()">
            <input
              nz-input
              id="product-brand"
              [formField]="model.brand"
              [attr.aria-invalid]="!!err.brand()"
              [attr.aria-describedby]="describedBy('product-brand', err.brand())"
            />
          </vs-form-field>
          <vs-form-field label="Model" for="product-model" [error]="err.model()">
            <input
              nz-input
              id="product-model"
              [formField]="model.model"
              [attr.aria-invalid]="!!err.model()"
              [attr.aria-describedby]="describedBy('product-model', err.model())"
            />
          </vs-form-field>
          <vs-form-field label="Nhóm sản phẩm" for="product-category" [required]="true" [error]="err.category()">
            <select
              id="product-category"
              class="vs-native-select w-full"
              [formField]="model.category"
              [attr.aria-invalid]="!!err.category()"
              [attr.aria-describedby]="describedBy('product-category', err.category())"
            >
              <option value="">Chọn…</option>
              @for (code of categories; track code) {
                <option [value]="code">{{ categoryLabels[code] }}</option>
              }
            </select>
          </vs-form-field>
          <vs-form-field label="Tình trạng" for="product-condition" [required]="true" [error]="err.condition()">
            <select
              id="product-condition"
              class="vs-native-select w-full"
              [formField]="model.condition"
              [attr.aria-invalid]="!!err.condition()"
              [attr.aria-describedby]="describedBy('product-condition', err.condition())"
            >
              <option value="">Chọn…</option>
              @for (code of conditions; track code) {
                <option [value]="code">{{ conditionLabels[code] }}</option>
              }
            </select>
          </vs-form-field>
          <vs-form-field label="Giá tham khảo (VND)" for="product-price" [error]="err.price()" [hint]="priceHint">
            <input
              nz-input
              id="product-price"
              inputmode="numeric"
              class="text-right tabular-nums"
              [formField]="model.price"
              [attr.aria-invalid]="!!err.price()"
              [attr.aria-describedby]="describedBy('product-price', err.price(), priceHint)"
            />
          </vs-form-field>
          <vs-form-field class="sm:col-span-2" label="Tóm tắt" for="product-summary" [error]="err.summary()" [hint]="summaryHint">
            <textarea
              nz-input
              id="product-summary"
              rows="2"
              [formField]="model.summary"
              [attr.aria-invalid]="!!err.summary()"
              [attr.aria-describedby]="describedBy('product-summary', err.summary(), summaryHint)"
            ></textarea>
          </vs-form-field>
          <vs-form-field
            class="sm:col-span-2"
            label="Mô tả chi tiết"
            for="product-description"
            [error]="err.description()"
            [hint]="descriptionHint"
          >
            <textarea
              nz-input
              id="product-description"
              rows="8"
              [formField]="model.description"
              [attr.aria-invalid]="!!err.description()"
              [attr.aria-describedby]="describedBy('product-description', err.description(), descriptionHint)"
            ></textarea>
          </vs-form-field>
        </div>
      </vs-panel>
      <vs-panel title="Thông số kỹ thuật">
        <fieldset class="space-y-3 p-4" [disabled]="locked()">
          <legend class="sr-only">Thông số kỹ thuật</legend>
          @for (spec of model.specifications; track $index; let i = $index) {
            <div class="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] items-end gap-2">
              <vs-form-field [label]="'Thông số ' + (i + 1)" [for]="'spec-label-' + i">
                <input
                  nz-input
                  [id]="'spec-label-' + i"
                  [formField]="spec.label"
                  [attr.aria-invalid]="wrongSpec(i) === 'label'"
                  [attr.aria-describedby]="wrongSpec(i) === 'label' ? 'specifications-error' : null"
                />
              </vs-form-field>
              <vs-form-field label="Giá trị" [for]="'spec-value-' + i">
                <input
                  nz-input
                  [id]="'spec-value-' + i"
                  [formField]="spec.value"
                  [attr.aria-invalid]="wrongSpec(i) === 'value'"
                  [attr.aria-describedby]="wrongSpec(i) === 'value' ? 'specifications-error' : null"
                />
              </vs-form-field>
              <button nz-button nzType="text" type="button" vsHint [attr.aria-label]="'Xóa thông số ' + (i + 1)" (click)="removeSpec(i)">
                <svg lucideTrash class="size-4" aria-hidden="true"></svg>
              </button>
            </div>
          } @empty {
            <p class="text-body-md text-muted">Chưa có thông số nào.</p>
          }
          @if (err.specifications()) {
            <p id="specifications-error" role="alert" class="text-body-sm text-error">{{ err.specifications() }}</p>
          }
          @if (values().specifications.length < maxSpecifications) {
            <button nz-button nzSize="small" type="button" (click)="addSpec()">
              <svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm thông số
            </button>
          }
        </fieldset>
        @if (!disabled()) {
          <div class="flex justify-end gap-actions border-t border-border bg-surface-subtle px-panel py-bar">
            <ng-content select="[vsFooter]" />
            <button nz-button nzType="primary" type="submit" [nzLoading]="model().submitting()">
              {{ model().submitting() ? submittingLabel() : submitLabel() }}
            </button>
          </div>
        }
      </vs-panel>
    </form>
  `,
})
export class ProductForm {
  readonly initial = input<ProductFormValues>(EMPTY_PRODUCT)
  /** Version of the product being edited; omitted for a new product. */
  readonly version = input<bigint>(0n)
  /** Fill the slug from the name until the slug is edited (new products). */
  readonly autoSlug = input(false)
  readonly disabled = input(false)
  readonly submitLabel = input.required<string>()
  readonly submittingLabel = input.required<string>()
  /** The command `save` sends, for its error. */
  readonly command = input.required<Pick<MutationRef<DescMessage, DescMessage>, 'error' | 'reset'>>()
  /** Receives the version the edits are based on (see EditBaseline); answers with the stored product, or nothing when refused. */
  readonly save = input.required<(values: ProductFormValues, expectedVersion: bigint) => Promise<Product | undefined>>()
  /** Where a stored product leads, once the form has nothing left to lose. */
  readonly leave = input<(stored: Product) => Promise<unknown>>()

  /** Also while a new product is stored: what is typed then would be saved as a second product. */
  protected readonly locked = computed<boolean>(() => this.disabled() || (this.autoSlug() && this.model().submitting()))
  protected readonly limits = PRODUCT_LIMITS
  protected readonly categories = CATEGORY_LIST
  protected readonly conditions = CONDITION_LIST
  protected readonly categoryLabels = CATEGORY_LABELS
  protected readonly conditionLabels = CONDITION_LABELS
  protected readonly maxSpecifications = MAX_SPECIFICATIONS
  protected readonly describedBy = describedBy
  protected readonly slugHint =
    'Phần cuối địa chỉ của sản phẩm trên website: chữ thường không dấu, số và dấu gạch ngang, ví dụ may-pha-la-marzocco-linea-mini.'
  protected readonly priceHint = 'Để trống để hiển thị “Liên hệ báo giá”.'
  protected readonly summaryHint = 'Hiển thị trong danh mục, tối đa 300 ký tự.'
  protected readonly descriptionHint = 'Văn bản thuần; để một dòng trống giữa các đoạn.'
  protected slugEdited = false

  protected readonly values = signal<ProductFormValues>(EMPTY_PRODUCT)
  protected readonly model = form(this.values, (path) => {
    disabled(path, { when: () => this.locked() })
    // maxLength also sets the controls' maxlength attribute; the server counts characters again.
    maxLength(path.name, PRODUCT_LIMITS.name)
    maxLength(path.slug, PRODUCT_LIMITS.slug)
    maxLength(path.brand, PRODUCT_LIMITS.brand)
    maxLength(path.model, PRODUCT_LIMITS.model)
    maxLength(path.price, 20)
    maxLength(path.summary, PRODUCT_LIMITS.summary)
    maxLength(path.description, PRODUCT_LIMITS.description)
    applyEach(path.specifications, (row) => {
      maxLength(row.label, PRODUCT_LIMITS.specLabel)
      maxLength(row.value, PRODUCT_LIMITS.specValue)
    })
    validate(path.name, ({ value }) => message(lengthError(value(), PRODUCT_LIMITS.name, true)))
    validate(path.slug, ({ value }) => message(slugError(value())))
    validate(path.brand, ({ value }) => message(lengthError(value(), PRODUCT_LIMITS.brand)))
    validate(path.model, ({ value }) => message(lengthError(value(), PRODUCT_LIMITS.model)))
    validate(path.category, ({ value }) => message(choiceError(value())))
    validate(path.condition, ({ value }) => message(choiceError(value())))
    validate(path.price, ({ value }) => message(priceError(value())))
    validate(path.summary, ({ value }) => message(lengthError(value(), PRODUCT_LIMITS.summary)))
    validate(path.description, ({ value }) => message(lengthError(value(), PRODUCT_LIMITS.description)))
    validate(path.specifications, ({ value }) => message(specificationsError(value())))
  })
  protected readonly baseline = signalFormBaseline(this.values, this.model)
  private readonly focusMistake = injectFocusMistake()
  private readonly slugTaken = new TakenValue(() => this.values().slug, 'Địa chỉ trang này đã được dùng cho một sản phẩm khác.')
  protected readonly err = {
    name: () => shownError(this.model.name()),
    slug: () => shownError(this.model.slug()) ?? this.slugTaken.error(),
    brand: () => shownError(this.model.brand()),
    model: () => shownError(this.model.model()),
    category: () => shownError(this.model.category()),
    condition: () => shownError(this.model.condition()),
    price: () => shownError(this.model.price()),
    summary: () => shownError(this.model.summary()),
    description: () => shownError(this.model.description()),
    specifications: () => shownError(this.model.specifications()),
  }

  constructor() {
    askBeforeLeaving(this.baseline.dirty)
    effect(() => {
      const initial = this.initial()
      const version = this.version()
      untracked(() => {
        this.slugEdited = !this.autoSlug()
        this.baseline.sync(initial, version)
      })
    })
  }

  /**
   * Suggests the slug from the name the field shows now: this listener can run before the form field
   * writes the model, so the model may still hold the previous name.
   */
  protected nameChanged(name: string): void {
    if (!this.slugEdited) this.values.update((value) => ({ ...value, slug: slugify(name) }))
  }

  protected addSpec(): void {
    this.values.update((value) => ({ ...value, specifications: [...value.specifications, { label: '', value: '' }] }))
  }

  protected removeSpec(index: number): void {
    this.values.update((value) => ({ ...value, specifications: value.specifications.filter((_, i) => i !== index) }))
    this.model.specifications().markAsDirty()
  }

  protected submitForm(): void {
    const expectedVersion = this.baseline.version()
    void submit(this.model, async () => {
      const sent = this.values()
      const stored = await this.save()(sent, expectedVersion)
      this.slugTaken.settle(this.command(), sent.slug)
      if (!stored) return undefined
      this.baseline.saved(productValues(stored), stored.version, sent)
      await this.leave()?.(stored)
      return undefined
    }).then(this.focusMistake)
  }

  /** The part of the row that is missing or too long, once the rows are checked. */
  protected wrongSpec(index: number): 'label' | 'value' | undefined {
    const row = this.values().specifications[index]
    return row && this.err.specifications() ? specificationProblem(row)?.part : undefined
  }
}
