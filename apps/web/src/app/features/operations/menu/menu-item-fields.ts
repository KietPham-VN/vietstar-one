import { ChangeDetectionStrategy, Component, input, model } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { NzInputModule } from 'ng-zorro-antd/input'
import { describedBy, FormFieldFrame } from '../../../shared/ui/form-field'
import { textError } from '../shared/validation'
import { type PricedRow, pricedRowErrors, PricedRows } from './priced-rows'

/** The server's limit (CreateMenuItem, UpdateMenuItem): 1 to 10 sizes, names of at most 30 characters. */
export const MAX_SIZES = 10

/** An item being created or edited. */
export interface ItemDraft {
  category: string
  name: string
  sizes: PricedRow[]
}

/**
 * The problems of an item draft, by field; empty when it can be sent. `single`: the only size has no name. In an edit
 * the only size may keep or drop its name, and at least one size stays on sale.
 */
export function menuItemErrors(draft: {
  category: string
  name: string
  single: boolean
  sizes: readonly Pick<PricedRow, 'name' | 'price'>[]
}): Record<string, string> {
  const errors: Record<string, string> = {}
  if (!draft.category) errors['category'] = 'Chọn danh mục.'
  const name = textError(draft.name, 80)
  if (name) errors['name'] = name
  const sizes = pricedRowErrors(draft.sizes, { prefix: 'size', nameMax: 30, named: !draft.single, duplicate: 'Tên cỡ bị trùng.' })
  return { ...errors, ...sizes }
}

/** The category, name and sizes of an item, shared by adding and editing it. Extra size options are projected. */
@Component({
  selector: 'vs-menu-item-fields',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, NzInputModule, FormFieldFrame, PricedRows],
  host: { class: 'block space-y-4' },
  template: `
    <div class="grid gap-4 sm:grid-cols-2">
      <vs-form-field label="Danh mục" for="item-category" [required]="true" [error]="errors()['category']">
        <select
          id="item-category"
          name="category"
          class="vs-native-select w-full"
          [ngModel]="draft().category"
          (ngModelChange)="patch({ category: $event })"
          [attr.aria-invalid]="!!errors()['category']"
          [attr.aria-describedby]="describedBy('item-category', errors()['category'])"
        >
          <option value="">Chọn danh mục</option>
          @for (c of categories(); track c.id) {
            <option [value]="c.id">{{ c.name }}{{ c.active ? '' : ' (ngừng bán)' }}</option>
          }
        </select>
      </vs-form-field>
      <vs-form-field label="Tên món" for="item-name" [required]="true" [error]="errors()['name']">
        <input
          nz-input
          id="item-name"
          name="name"
          autocomplete="off"
          maxlength="80"
          [ngModel]="draft().name"
          (ngModelChange)="patch({ name: $event })"
          [attr.aria-invalid]="!!errors()['name']"
          [attr.aria-describedby]="describedBy('item-name', errors()['name'])"
        />
      </vs-form-field>
    </div>
    <fieldset class="space-y-3">
      <legend class="text-label-lg text-foreground">Cỡ và giá mặc định</legend>
      <ng-content />
      <vs-priced-rows
        prefix="size"
        noun="cỡ"
        [named]="named()"
        [optionalAlone]="optionalAlone()"
        [disabled]="disabled()"
        [maxRows]="maxSizes"
        [errors]="errors()"
        [rows]="draft().sizes"
        (rowsChange)="patch({ sizes: $event })"
      />
    </fieldset>
  `,
})
export class MenuItemFields {
  readonly draft = model.required<ItemDraft>()
  readonly categories = input.required<readonly { id: string; name: string; active: boolean }[]>()
  readonly errors = input<Record<string, string>>({})
  /** Sizes have names (false: an item with one unnamed size, while adding it). */
  readonly named = input(true)
  readonly optionalAlone = input(false)
  /** The form is locked (`PricedRows`). */
  readonly disabled = input(false)
  protected readonly maxSizes = MAX_SIZES
  protected readonly describedBy = describedBy

  protected patch(change: Partial<ItemDraft>): void {
    this.draft.update((draft) => ({ ...draft, ...change }))
  }
}
