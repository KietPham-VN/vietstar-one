import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Router, RouterLink } from '@angular/router'
import { LucidePlus, LucideX } from '@lucide/angular'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzMessageService } from 'ng-zorro-antd/message'
import { fingerprintOf, IdempotencyKey } from '../../../core/forms/idempotency'
import { parseVnd } from '../../../core/operations/values'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { describedBy, FormFieldFrame } from '../../../shared/ui/form-field'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { textError } from '../shared/validation'

/** The server's limits (CreateMenuItem): 1 to 10 sizes, names of at most 30 characters, prices up to 100 million VND. */
const MAX_SIZES = 10
const MAX_PRICE_VND = 100_000_000n

interface SizeDraft {
  key: number
  name: string
  price: string
}

/** The problems of an item draft, by field; empty when it can be sent. */
export function menuItemErrors(draft: { category: string; name: string; single: boolean; sizes: readonly SizeDraft[] }) {
  const errors: Record<string, string> = {}
  if (!draft.category) errors['category'] = 'Chọn danh mục.'
  const name = textError(draft.name, 80)
  if (name) errors['name'] = name
  const seen = new Set<string>()
  draft.sizes.forEach((size, index) => {
    if (!draft.single) {
      const sizeName = size.name.trim()
      const nameError = textError(sizeName, 30) ?? (seen.has(sizeName.toLowerCase()) ? 'Tên cỡ bị trùng.' : undefined)
      if (nameError) errors[`size-name-${index}`] = nameError
      seen.add(sizeName.toLowerCase())
    }
    if (parseVnd(size.price, MAX_PRICE_VND) === null) errors[`size-price-${index}`] = 'Nhập giá từ 0 đến 100.000.000, ví dụ 29.000.'
  })
  return errors
}

/** Adds an item to the company menu (CreateMenuItem): a category, a name and one to ten sizes with default prices. */
@Component({
  selector: 'vs-menu-item-create-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    LucidePlus,
    LucideX,
    NzButtonModule,
    NzInputModule,
    ErrorAlert,
    FormFieldFrame,
    PageHeader,
    Panel,
    QueryState,
    EmptyState,
  ],
  template: `
    <vs-page-header
      title="Thêm món"
      description="Món thuộc thực đơn chung. Món bán được tại chi nhánh khi mọi cỡ đã có công thức. Tên, cỡ và giá chưa sửa được sau khi tạo."
    />
    <vs-query-state [query]="menu">
      <ng-template>
        @if (categories().length === 0) {
          <vs-empty-state title="Chưa có danh mục nào" description="Thêm danh mục tại trang Thực đơn trước khi thêm món." />
        } @else {
          <vs-panel title="Thông tin món" class="max-w-3xl">
            <form novalidate (submit)="$event.preventDefault(); save()">
              <div class="space-y-4 p-4">
                @if (create.error()) {
                  <vs-error-alert [error]="create.error()" />
                }
                <div class="grid gap-4 sm:grid-cols-2">
                  <vs-form-field label="Danh mục" for="item-category" [required]="true" [error]="shown()['category']">
                    <select
                      id="item-category"
                      name="category"
                      class="vs-native-select w-full"
                      [ngModel]="category()"
                      (ngModelChange)="category.set($event)"
                      [attr.aria-invalid]="!!shown()['category']"
                      [attr.aria-describedby]="describedBy('item-category', shown()['category'])"
                    >
                      <option value="">Chọn danh mục</option>
                      @for (c of categories(); track c.id) {
                        <option [value]="c.id">{{ c.name }}</option>
                      }
                    </select>
                  </vs-form-field>
                  <vs-form-field label="Tên món" for="item-name" [required]="true" [error]="shown()['name']">
                    <input
                      nz-input
                      id="item-name"
                      name="name"
                      autocomplete="off"
                      maxlength="80"
                      [ngModel]="name()"
                      (ngModelChange)="name.set($event)"
                      [attr.aria-invalid]="!!shown()['name']"
                      [attr.aria-describedby]="describedBy('item-name', shown()['name'])"
                    />
                  </vs-form-field>
                </div>
                <fieldset class="space-y-3">
                  <legend class="text-label-lg text-foreground">Cỡ và giá mặc định</legend>
                  <label class="flex items-center gap-2 text-body-md">
                    <input type="checkbox" name="single" [ngModel]="single()" (ngModelChange)="setSingle($event)" />
                    Món chỉ có một cỡ
                  </label>
                  @for (size of sizes(); track size.key; let i = $index) {
                    <div class="flex flex-wrap items-start gap-3">
                      @if (!single()) {
                        <vs-form-field
                          class="w-40"
                          [label]="'Tên cỡ ' + (i + 1)"
                          [for]="'size-name-' + i"
                          [required]="true"
                          [error]="shown()['size-name-' + i]"
                        >
                          <input
                            nz-input
                            [id]="'size-name-' + i"
                            [name]="'size-name-' + i"
                            autocomplete="off"
                            maxlength="30"
                            [ngModel]="size.name"
                            (ngModelChange)="updateSize(i, { name: $event })"
                            [attr.aria-invalid]="!!shown()['size-name-' + i]"
                            [attr.aria-describedby]="describedBy('size-name-' + i, shown()['size-name-' + i])"
                          />
                        </vs-form-field>
                      }
                      <vs-form-field
                        class="w-48"
                        [label]="single() ? 'Giá (VND)' : 'Giá cỡ ' + (i + 1) + ' (VND)'"
                        [for]="'size-price-' + i"
                        [required]="true"
                        [error]="shown()['size-price-' + i]"
                      >
                        <input
                          nz-input
                          [id]="'size-price-' + i"
                          [name]="'size-price-' + i"
                          inputmode="numeric"
                          autocomplete="off"
                          class="text-right tabular-nums"
                          [ngModel]="size.price"
                          (ngModelChange)="updateSize(i, { price: $event })"
                          [attr.aria-invalid]="!!shown()['size-price-' + i]"
                          [attr.aria-describedby]="describedBy('size-price-' + i, shown()['size-price-' + i])"
                        />
                      </vs-form-field>
                      @if (!single() && sizes().length > 1) {
                        <button
                          nz-button
                          nzType="text"
                          type="button"
                          class="mt-6"
                          [attr.aria-label]="'Bỏ cỡ ' + (i + 1)"
                          (click)="removeSize(i)"
                        >
                          <svg lucideX class="size-4" aria-hidden="true"></svg>
                        </button>
                      }
                    </div>
                  }
                  @if (!single() && sizes().length < maxSizes) {
                    <button nz-button type="button" (click)="addSize()">
                      <svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm cỡ
                    </button>
                  }
                </fieldset>
              </div>
              <div class="flex justify-end gap-2 border-t border-border bg-surface-subtle px-4 py-3">
                <a nz-button routerLink="/operations/menu">Hủy</a>
                <button nz-button nzType="primary" type="submit" [nzLoading]="saving()">Thêm món</button>
              </div>
            </form>
          </vs-panel>
        }
      </ng-template>
    </vs-query-state>
  `,
})
export class MenuItemCreatePage {
  private readonly router = inject(Router)
  private readonly queryClient = inject(QueryClient)
  private readonly notify = inject(NzMessageService)
  private readonly idempotency = new IdempotencyKey()
  private nextKey = 2
  protected readonly describedBy = describedBy
  protected readonly maxSizes = MAX_SIZES
  protected readonly menu = injectQuery(() => ({ method: MenuService.method.getMenu, input: {} }))
  protected readonly categories = computed(() =>
    (this.menu.data()?.categories ?? []).filter((c) => c.active).toSorted((a, b) => a.position - b.position),
  )
  protected readonly create = injectMutation(MenuService.method.createMenuItem)

  protected readonly category = signal('')
  protected readonly name = signal('')
  protected readonly single = signal(false)
  protected readonly sizes = signal<SizeDraft[]>([
    { key: 0, name: 'M', price: '' },
    { key: 1, name: 'L', price: '' },
  ])
  protected readonly saving = signal(false)
  private readonly submitted = signal(false)
  private readonly errors = computed(() =>
    menuItemErrors({ category: this.category(), name: this.name(), single: this.single(), sizes: this.sizes() }),
  )
  /** Errors show once the user tried to save. */
  protected readonly shown = computed(() => (this.submitted() ? this.errors() : {}))

  protected setSingle(single: boolean): void {
    this.single.set(single)
    if (single) this.sizes.update((sizes) => [{ ...(sizes[0] ?? { key: this.nextKey++, price: '' }), name: '' }])
  }

  protected updateSize(index: number, change: Partial<SizeDraft>): void {
    this.sizes.update((sizes) => sizes.map((size, i) => (i === index ? { ...size, ...change } : size)))
  }

  protected addSize(): void {
    this.sizes.update((sizes) => [...sizes, { key: this.nextKey++, name: '', price: '' }])
  }

  protected removeSize(index: number): void {
    this.sizes.update((sizes) => sizes.filter((_, i) => i !== index))
  }

  protected async save(): Promise<void> {
    this.submitted.set(true)
    if (Object.keys(this.errors()).length > 0 || this.saving()) return
    const input = {
      categoryId: this.category(),
      name: this.name().trim(),
      variants: this.sizes().map((size) => ({
        name: this.single() ? '' : size.name.trim(),
        priceVnd: parseVnd(size.price, MAX_PRICE_VND) ?? 0n,
      })),
    }
    this.saving.set(true)
    try {
      await this.idempotency.run(fingerprintOf(input), (idempotencyKey) => this.create.mutate({ ...input, idempotencyKey }))
      this.queryClient.invalidate(MenuService)
      this.notify.success('Đã thêm món vào thực đơn.')
      await this.router.navigate(['/operations/menu'])
    } catch {
      // The error alert shows the server's answer.
    } finally {
      this.saving.set(false)
    }
  }
}
