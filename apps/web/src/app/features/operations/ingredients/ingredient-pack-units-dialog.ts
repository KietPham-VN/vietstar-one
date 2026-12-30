import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Code } from '@connectrpc/connect'
import { LucidePlus, LucideX } from '@lucide/angular'
import { type Ingredient, InventoryService } from '@vietstar/api-client/operations/inventory'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzCheckboxModule } from 'ng-zorro-antd/checkbox'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzMessageService } from 'ng-zorro-antd/message'
import { connectCode } from '../../../core/errors'
import { fingerprintOf, IdempotencyKey } from '../../../core/forms/idempotency'
import { baseUnitLabel, formatMilli, parseQuantity } from '../../../core/operations/values'
import { injectMutation } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { Dialog } from '../../../shared/ui/dialog'
import { BesideFields } from '../../../shared/ui/beside-fields'
import { describedBy, FormFieldFrame } from '../../../shared/ui/form-field'
import { textError } from '../shared/validation'
import { Hint } from '../../../shared/ui/hint'

/** At most ten pack units per ingredient (SetIngredientPackUnits). */
export const MAX_PACK_UNITS = 10
/** The largest factor, in thousandths of the base unit: a million base units. */
const MAX_FACTOR_MILLI = 1_000_000_000n

/** A pack unit being edited: an existing one keeps its id; a new one has none and may still be dropped. */
export interface PackUnitRow {
  key: number
  id: string
  name: string
  factor: string
  active: boolean
}

/** The problems of the rows by field (`name-0`, `factor-0`), and the pack units to send when there are none. */
export function checkPackUnits(rows: readonly PackUnitRow[]) {
  const errors: Record<string, string> = {}
  const units: { id: string; name: string; factor: { milli: bigint }; active: boolean }[] = []
  const names = new Set<string>()
  rows.forEach((row, index) => {
    const name = row.name.trim()
    const nameError = textError(row.name, 40) ?? (names.has(name) ? 'Tên đơn vị đóng gói bị trùng.' : undefined)
    if (nameError) errors[`name-${index}`] = nameError
    names.add(name)
    const milli = parseQuantity(row.factor, MAX_FACTOR_MILLI)
    if (milli === null) errors[`factor-${index}`] = 'Nhập số lớn hơn 0, tối đa 1.000.000, phần thập phân dùng dấu phẩy, tối đa 3 chữ số.'
    else units.push({ id: row.id, name, factor: { milli }, active: row.active })
  })
  return { errors, units }
}

/**
 * The pack units of an ingredient (SetIngredientPackUnits): a name and how many base units one pack holds. Every
 * existing pack unit is sent; one is removed by deactivating it, and a receipt already posted keeps the factor it was
 * entered with.
 */
@Component({
  selector: 'vs-ingredient-pack-units-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    LucidePlus,
    LucideX,
    NzButtonModule,
    NzCheckboxModule,
    NzInputModule,
    BesideFields,
    Dialog,
    ErrorAlert,
    FormFieldFrame,
    Hint,
  ],
  template: `
    <vs-dialog
      #dialog
      [open]="!!ingredient()"
      [title]="'Đơn vị đóng gói: ' + (ingredient()?.name ?? '')"
      description="Ví dụ 1 Hộp = 50 g. Nhập kho theo đơn vị đóng gói quy về đơn vị cơ bản; công thức vẫn dùng đơn vị cơ bản."
      width="w-[min(40rem,calc(100vw-2rem))]"
      [busy]="saving()"
      (closed)="closed.emit()"
    >
      <form id="pack-units-form" novalidate (submit)="$event.preventDefault(); save()">
        <!-- Locked while saving: the request is the rows as they were, and success closes the dialog. -->
        <fieldset class="space-y-3" [disabled]="saving()">
          @if (error()) {
            <vs-error-alert [error]="error()" [overrides]="overrides" />
          }
          @if (rows().length === 0) {
            <p class="text-body-md text-muted">Chưa có đơn vị đóng gói nào.</p>
          }
          @for (row of rows(); track row.key; let i = $index) {
            <div class="flex flex-wrap items-start gap-3" role="group" [attr.aria-label]="'Đơn vị đóng gói ' + (i + 1)">
              <vs-form-field
                class="min-w-40 flex-1"
                [label]="'Tên ' + (i + 1)"
                [for]="'pack-name-' + i"
                [required]="true"
                [error]="shown()['name-' + i]"
              >
                <input
                  nz-input
                  autocomplete="off"
                  maxlength="40"
                  [id]="'pack-name-' + i"
                  [name]="'pack-name-' + i"
                  [ngModel]="row.name"
                  (ngModelChange)="update(i, { name: $event })"
                  [attr.aria-invalid]="!!shown()['name-' + i]"
                  [attr.aria-describedby]="describedBy('pack-name-' + i, shown()['name-' + i])"
                />
              </vs-form-field>
              <vs-form-field
                class="w-40"
                [label]="'Quy đổi (' + unit() + ') ' + (i + 1)"
                [for]="'pack-factor-' + i"
                [required]="true"
                [error]="shown()['factor-' + i]"
              >
                <input
                  nz-input
                  class="text-right tabular-nums"
                  inputmode="decimal"
                  autocomplete="off"
                  [id]="'pack-factor-' + i"
                  [name]="'pack-factor-' + i"
                  [ngModel]="row.factor"
                  (ngModelChange)="update(i, { factor: $event })"
                  [attr.aria-invalid]="!!shown()['factor-' + i]"
                  [attr.aria-describedby]="describedBy('pack-factor-' + i, shown()['factor-' + i])"
                />
              </vs-form-field>
              @if (row.id) {
                <vs-beside-fields>
                  <label nz-checkbox [nzDisabled]="saving()" [nzChecked]="row.active" (nzCheckedChange)="update(i, { active: $event })"
                    >Đang dùng</label
                  >
                </vs-beside-fields>
              } @else {
                <vs-beside-fields>
                  <button
                    nz-button
                    nzType="text"
                    type="button"
                    vsHint
                    [attr.aria-label]="'Bỏ đơn vị đóng gói ' + (i + 1)"
                    (click)="remove(i)"
                  >
                    <svg lucideX class="size-4" aria-hidden="true"></svg>
                  </button>
                </vs-beside-fields>
              }
            </div>
          }
          <button nz-button type="button" [disabled]="rows().length >= max" (click)="add()">
            <svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm đơn vị đóng gói
          </button>
          @if (rows().length >= max) {
            <p class="text-body-sm text-muted">Mỗi nguyên liệu có tối đa {{ max }} đơn vị đóng gói.</p>
          }
        </fieldset>
      </form>
      <ng-container vsDialogActions>
        <button nz-button type="button" (click)="dialog.close()">Hủy</button>
        <button nz-button nzType="primary" type="submit" form="pack-units-form" [nzLoading]="saving()">Lưu đơn vị đóng gói</button>
      </ng-container>
    </vs-dialog>
  `,
})
export class IngredientPackUnitsDialog {
  private readonly queryClient = inject(QueryClient)
  private readonly notify = inject(NzMessageService)
  private readonly idempotency = new IdempotencyKey()
  private nextKey = 0

  /** The ingredient whose pack units are edited; none closes the dialog. */
  readonly ingredient = input<Ingredient>()
  readonly closed = output()

  protected readonly describedBy = describedBy
  protected readonly max = MAX_PACK_UNITS
  protected readonly overrides = {
    [Code.InvalidArgument]: 'Tên đơn vị đóng gói bị trùng hoặc quy đổi không hợp lệ. Vui lòng kiểm tra lại.',
    [Code.Aborted]: 'Nguyên liệu vừa được thay đổi ở nơi khác. Đóng hộp thoại và mở lại sau khi danh sách tải lại để sửa từ bản mới.',
  }
  private readonly setPackUnits = injectMutation(InventoryService.method.setIngredientPackUnits)

  protected readonly unit = computed(() => baseUnitLabel(this.ingredient()?.baseUnit ?? BaseUnit.UNSPECIFIED))
  protected readonly rows = signal<PackUnitRow[]>([])
  protected readonly saving = signal(false)
  protected readonly error = signal<unknown>(undefined)
  private readonly submitted = signal(false)
  private readonly checked = computed(() => checkPackUnits(this.rows()))
  protected readonly shown = computed(() => (this.submitted() ? this.checked().errors : {}))
  /** The ingredient as it was when the dialog opened: its version is the one the change is made from. */
  private opened: Ingredient | undefined
  /** Which ingredient is open: the rows start again only when it changes, not when the same one reloads. */
  private readonly openedId = computed(() => this.ingredient()?.id)

  constructor() {
    effect(() => {
      if (!this.openedId()) return
      untracked(() => {
        const ingredient = this.ingredient()
        this.opened = ingredient
        this.rows.set(
          (ingredient?.packUnits ?? []).map((pack) => ({
            key: this.nextKey++,
            id: pack.id,
            name: pack.name,
            factor: formatMilli(pack.factor?.milli ?? 0n).replaceAll('.', ''),
            active: pack.active,
          })),
        )
        this.submitted.set(false)
        this.error.set(undefined)
      })
    })
  }

  protected update(index: number, change: Partial<PackUnitRow>): void {
    this.rows.update((rows) => rows.map((row, i) => (i === index ? { ...row, ...change } : row)))
  }

  protected add(): void {
    this.rows.update((rows) => [...rows, { key: this.nextKey++, id: '', name: '', factor: '', active: true }])
  }

  protected remove(index: number): void {
    this.rows.update((rows) => rows.filter((_, i) => i !== index))
  }

  protected async save(): Promise<void> {
    this.submitted.set(true)
    const ingredient = this.opened
    const { errors, units } = this.checked()
    if (!ingredient || Object.keys(errors).length > 0 || this.saving()) return
    const input = { ingredientId: ingredient.id, packUnits: units, expectedVersion: ingredient.version }
    this.saving.set(true)
    this.error.set(undefined)
    try {
      await this.idempotency.run(fingerprintOf(input), (idempotencyKey) => this.setPackUnits.mutate({ ...input, idempotencyKey }))
      this.queryClient.invalidate(InventoryService)
      this.notify.success('Đã lưu đơn vị đóng gói.')
      this.saving.set(false)
      this.closed.emit()
    } catch (failure) {
      this.error.set(failure)
      this.saving.set(false)
      // Changed elsewhere: reload the list, and keep this draft and the version it was made from; it is never sent
      // again against the new version without the user reopening the dialog.
      if (connectCode(failure) === Code.Aborted) this.queryClient.invalidate(InventoryService)
    }
  }
}
