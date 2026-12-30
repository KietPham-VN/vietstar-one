import { ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { LucidePlus, LucideX } from '@lucide/angular'
import type { Ingredient } from '@vietstar/api-client/operations/inventory'
import type { ServiceMode } from '@vietstar/api-client/operations/orders'
import type { EnteredUnit } from '@vietstar/api-client/operations/values'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzCheckboxModule } from 'ng-zorro-antd/checkbox'
import { NzInputModule } from 'ng-zorro-antd/input'
import { enteredUnitLabel, enteredUnitsFor } from '../../../core/operations/values'
import { BesideFields } from '../../../shared/ui/beside-fields'
import { describedBy, FormFieldFrame } from '../../../shared/ui/form-field'
import { Hint } from '../../../shared/ui/hint'
import { type DraftLine, emptyLine, SERVICE_MODES, unitFor } from './recipe-draft'

/**
 * The lines of a recipe being written: ingredient, quantity, unit and the service modes each line applies to. All three
 * modes ticked is every mode; the same ingredient may appear on two lines for modes that do not overlap.
 */
@Component({
  selector: 'vs-recipe-lines-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, LucidePlus, LucideX, NzButtonModule, NzCheckboxModule, NzInputModule, BesideFields, FormFieldFrame, Hint],
  host: { class: 'block space-y-3' },
  template: `
    @for (line of lines(); track line.key; let i = $index) {
      <div class="flex flex-wrap items-start gap-3 border-b border-border pb-3" role="group" [attr.aria-label]="'Dòng ' + (i + 1)">
        <vs-form-field
          class="min-w-56 flex-1 max-sm:basis-3/4"
          [label]="'Nguyên liệu ' + (i + 1)"
          [for]="fieldId() + '-ingredient-' + i"
          [error]="errors()['ingredient-' + i]"
        >
          <select
            class="vs-native-select w-full"
            [id]="fieldId() + '-ingredient-' + i"
            [name]="fieldId() + '-ingredient-' + i"
            [ngModel]="line.ingredientId"
            (ngModelChange)="setIngredient(i, $event)"
            [attr.aria-invalid]="!!errors()['ingredient-' + i]"
            [attr.aria-describedby]="describedBy(fieldId() + '-ingredient-' + i, errors()['ingredient-' + i])"
          >
            <option value="">Chọn nguyên liệu</option>
            @for (ingredient of ingredients(); track ingredient.id) {
              <option [value]="ingredient.id">{{ ingredient.name }}</option>
            }
          </select>
        </vs-form-field>
        <vs-form-field
          class="w-40 max-sm:order-1"
          [label]="'Định lượng ' + (i + 1)"
          [for]="fieldId() + '-quantity-' + i"
          [error]="errors()['quantity-' + i]"
        >
          <input
            nz-input
            class="text-right tabular-nums"
            inputmode="decimal"
            autocomplete="off"
            [id]="fieldId() + '-quantity-' + i"
            [name]="fieldId() + '-quantity-' + i"
            [ngModel]="line.quantity"
            (ngModelChange)="update(i, { quantity: $event })"
            [attr.aria-invalid]="!!errors()['quantity-' + i]"
            [attr.aria-describedby]="describedBy(fieldId() + '-quantity-' + i, errors()['quantity-' + i])"
          />
        </vs-form-field>
        <vs-form-field class="w-28 max-sm:order-1" [label]="'Đơn vị ' + (i + 1)" [for]="fieldId() + '-unit-' + i">
          <select
            class="vs-native-select w-full"
            [id]="fieldId() + '-unit-' + i"
            [name]="fieldId() + '-unit-' + i"
            [ngModel]="line.unit"
            (ngModelChange)="update(i, { unit: +$event })"
          >
            @for (unit of unitsOf(line.ingredientId); track unit) {
              <option [value]="unit">{{ unitLabel(unit) }}</option>
            }
          </select>
        </vs-form-field>
        <fieldset
          class="min-w-64 max-sm:order-1"
          [attr.aria-describedby]="errors()['modes-' + i] ? fieldId() + '-modes-' + i + '-error' : null"
        >
          <legend class="mb-1.5 text-body-md">
            <span class="text-label-lg text-foreground">Áp dụng cho<span class="sr-only"> dòng {{ i + 1 }}</span></span>
          </legend>
          <div class="flex h-9 flex-wrap items-center gap-x-3">
            @for (option of modes; track option.mode) {
              <label
                nz-checkbox
                [nzChecked]="line.modes.includes(option.mode)"
                [nzDisabled]="disabled()"
                (nzCheckedChange)="toggle(i, option.mode, $event)"
                >{{ option.label }}</label
              >
            }
          </div>
          @if (errors()['modes-' + i]; as modesError) {
            <p [id]="fieldId() + '-modes-' + i + '-error'" role="alert" class="mt-1 text-body-sm text-error">{{ modesError }}</p>
          }
        </fieldset>
        @if (lines().length > 1) {
          <!-- On a phone beside the ingredient it removes, with the other fields below. -->
          <vs-beside-fields>
            <button nz-button nzType="text" type="button" vsHint [attr.aria-label]="'Bỏ dòng ' + (i + 1)" (click)="remove(i)">
              <svg lucideX class="size-4" aria-hidden="true"></svg>
            </button>
          </vs-beside-fields>
        }
      </div>
    }
    <button nz-button type="button" (click)="add()"><svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm nguyên liệu</button>
  `,
})
export class RecipeLinesEditor {
  readonly lines = model.required<DraftLine[]>()
  /** The start of the fields' ids, unique on the page (`line` gives `line-ingredient-0`). */
  readonly fieldId = input('line')
  /** NG-ZORRO's checkbox ignores a disabled fieldset, so the form passes its saving state too. */
  readonly disabled = input(false)
  /** The active ingredients a line may use. */
  readonly ingredients = input.required<readonly Ingredient[]>()
  /** The problems to show, by field (`checkDraft`). */
  readonly errors = input<Readonly<Record<string, string>>>({})

  protected readonly describedBy = describedBy
  protected readonly unitLabel = enteredUnitLabel
  protected readonly modes = SERVICE_MODES
  private readonly byId = computed(() => new Map(this.ingredients().map((ingredient) => [ingredient.id, ingredient])))

  protected unitsOf(ingredientId: string): EnteredUnit[] {
    const ingredient = this.byId().get(ingredientId)
    return ingredient ? enteredUnitsFor(ingredient.baseUnit) : []
  }

  protected setIngredient(index: number, ingredientId: string): void {
    this.lines.update((lines) =>
      lines.map((line, i) => (i === index ? { ...line, ingredientId, unit: unitFor(this.byId().get(ingredientId), line.unit) } : line)),
    )
  }

  protected update(index: number, change: Partial<DraftLine>): void {
    this.lines.update((lines) => lines.map((line, i) => (i === index ? { ...line, ...change } : line)))
  }

  protected toggle(index: number, mode: ServiceMode, checked: boolean): void {
    const line = this.lines()[index]
    if (!line) return
    const modes = checked ? [...line.modes, mode] : line.modes.filter((candidate) => candidate !== mode)
    this.update(index, { modes })
  }

  protected add(): void {
    this.lines.update((lines) => [...lines, emptyLine(Math.max(-1, ...lines.map((line) => line.key)) + 1)])
  }

  protected remove(index: number): void {
    this.lines.update((lines) => lines.filter((_, i) => i !== index))
  }
}
