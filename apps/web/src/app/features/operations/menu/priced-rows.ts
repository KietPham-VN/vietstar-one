import { ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { LucidePlus, LucideX } from '@lucide/angular'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzCheckboxModule } from 'ng-zorro-antd/checkbox'
import { NzInputModule } from 'ng-zorro-antd/input'
import { formatVnd, parseVnd } from '../../../core/operations/values'
import { BesideFields } from '../../../shared/ui/beside-fields'
import { describedBy, FormFieldFrame } from '../../../shared/ui/form-field'
import { optionalTextError, textError } from '../shared/validation'
import { Hint } from '../../../shared/ui/hint'

/** The server's price limit for sizes and modifiers (CreateMenuItem.MaxPrice): whole VND from 0 to 100 million. */
export const MAX_MENU_PRICE_VND = 100_000_000n
export const PRICE_ERROR = 'Nhập giá từ 0 đến 100.000.000, ví dụ 29.000.'

/** A size or a modifier being edited: an existing one has its id and can only be deactivated, a new one is removed. */
export interface PricedRow {
  key: number
  id?: string
  name: string
  price: string
  active: boolean
}

/** What the rows are: sizes of an item or modifiers of a group. */
export interface RowRules {
  /** Field ids and error keys: `${prefix}-name-${index}`, `${prefix}-price-${index}`. */
  prefix: string
  nameMax: number
  /** Names are entered (false: the only size of an item without sizes). */
  named: boolean
  /** The one row may have an empty name (the only size of an item). */
  optionalAlone?: boolean
  duplicate: string
}

/** The problems of priced rows by field id: names required, distinct (ignoring case) and short enough; prices in range. */
export function pricedRowErrors(rows: readonly Pick<PricedRow, 'name' | 'price'>[], rules: RowRules): Record<string, string> {
  const errors: Record<string, string> = {}
  const seen = new Set<string>()
  rows.forEach((row, index) => {
    if (rules.named) {
      const name = row.name.trim()
      const lengthError = rules.optionalAlone && rows.length === 1 ? optionalTextError(name, rules.nameMax) : textError(name, rules.nameMax)
      const nameError = lengthError ?? (seen.has(name.toLowerCase()) ? rules.duplicate : undefined)
      if (nameError) errors[`${rules.prefix}-name-${index}`] = nameError
      seen.add(name.toLowerCase())
    }
    if (parseVnd(row.price, MAX_MENU_PRICE_VND) === null) errors[`${rules.prefix}-price-${index}`] = PRICE_ERROR
  })
  return errors
}

/** The rows of saved sizes or modifiers, keyed by position. */
export function rowsFrom(saved: readonly { id: string; name: string; priceVnd: bigint; active: boolean }[]): PricedRow[] {
  return saved.map((row, key) => ({ key, id: row.id, name: row.name, price: formatVnd(row.priceVnd), active: row.active }))
}

/** The rows as sent in an edit: existing ones by id, new ones with an empty id. */
export function rowChanges(rows: readonly PricedRow[], named = true) {
  return rows.map((row) => ({
    id: row.id ?? '',
    name: named ? row.name.trim() : '',
    priceVnd: parseVnd(row.price, MAX_MENU_PRICE_VND) ?? 0n,
    active: row.active,
  }))
}

/**
 * Name and price rows of sizes or modifiers. A new row can be removed; a saved one is kept and switched off instead,
 * because records the POS and the audit trail refer to are never deleted.
 */
@Component({
  selector: 'vs-priced-rows',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, LucidePlus, LucideX, NzButtonModule, NzCheckboxModule, NzInputModule, BesideFields, FormFieldFrame, Hint],
  host: { class: 'block space-y-3' },
  template: `
    @for (row of rows(); track row.key; let i = $index) {
      <div class="flex flex-wrap items-start gap-3">
        @if (named()) {
          <vs-form-field
            [class]="nameMax() > 30 ? 'w-56' : 'w-40'"
            [label]="'Tên ' + noun() + ' ' + (i + 1)"
            [for]="id('name', i)"
            [required]="!(optionalAlone() && rows().length === 1)"
            [error]="errors()[id('name', i)]"
          >
            <input
              nz-input
              [id]="id('name', i)"
              [name]="id('name', i)"
              autocomplete="off"
              [maxlength]="nameMax()"
              [ngModel]="row.name"
              (ngModelChange)="update(i, { name: $event })"
              [attr.aria-invalid]="!!errors()[id('name', i)]"
              [attr.aria-describedby]="describedBy(id('name', i), errors()[id('name', i)])"
            />
          </vs-form-field>
        }
        <vs-form-field
          class="w-48"
          [label]="named() ? 'Giá ' + noun() + ' ' + (i + 1) + ' (VND)' : 'Giá (VND)'"
          [for]="id('price', i)"
          [required]="true"
          [error]="errors()[id('price', i)]"
        >
          <input
            nz-input
            [id]="id('price', i)"
            [name]="id('price', i)"
            inputmode="numeric"
            autocomplete="off"
            class="text-right tabular-nums"
            [ngModel]="row.price"
            (ngModelChange)="update(i, { price: $event })"
            [attr.aria-invalid]="!!errors()[id('price', i)]"
            [attr.aria-describedby]="describedBy(id('price', i), errors()[id('price', i)])"
          />
        </vs-form-field>
        @if (row.id) {
          <vs-beside-fields>
            <label nz-checkbox [nzChecked]="row.active" [nzDisabled]="disabled()" (nzCheckedChange)="update(i, { active: $event })"
              >Đang bán<span class="sr-only"> ({{ noun() }} {{ i + 1 }})</span></label
            >
          </vs-beside-fields>
        } @else if (rows().length > 1) {
          <vs-beside-fields>
            <button nz-button nzType="text" type="button" vsHint [attr.aria-label]="'Bỏ ' + noun() + ' ' + (i + 1)" (click)="remove(i)">
              <svg lucideX class="size-4" aria-hidden="true"></svg>
            </button>
          </vs-beside-fields>
        }
      </div>
    }
    @if (named() && rows().length < maxRows()) {
      <button nz-button type="button" (click)="add()"><svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm {{ noun() }}</button>
    }
  `,
})
export class PricedRows {
  readonly rows = model.required<PricedRow[]>()
  readonly errors = input<Record<string, string>>({})
  readonly prefix = input.required<string>()
  /** What a row is, in the labels: "cỡ" or "tùy chọn". */
  readonly noun = input.required<string>()
  readonly nameMax = input(30)
  readonly maxRows = input(10)
  readonly named = input(true)
  readonly optionalAlone = input(false)
  /** NG-ZORRO's checkbox ignores a disabled fieldset, so the form passes its locked state too. */
  readonly disabled = input(false)
  protected readonly describedBy = describedBy
  private readonly nextKey = computed(() => Math.max(-1, ...this.rows().map((row) => row.key)) + 1)

  protected id(field: 'name' | 'price' | 'active', index: number): string {
    return `${this.prefix()}-${field}-${index}`
  }

  protected update(index: number, change: Partial<PricedRow>): void {
    this.rows.update((rows) => rows.map((row, i) => (i === index ? { ...row, ...change } : row)))
  }

  protected add(): void {
    const key = this.nextKey()
    this.rows.update((rows) => [...rows, { key, name: '', price: '', active: true }])
  }

  protected remove(index: number): void {
    this.rows.update((rows) => rows.filter((_, i) => i !== index))
  }
}
