import { ChangeDetectionStrategy, Component, input } from '@angular/core'
import type { Ingredient } from '@vietstar/api-client/operations/inventory'
import type { Recipe } from '@vietstar/api-client/operations/recipes'
import type { BaseUnit } from '@vietstar/api-client/operations/values'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { formatQuantity, toBaseMilli } from '../../../core/operations/values'
import { type LineInput, modesText } from './recipe-draft'

/** A difference between two versions of a recipe: `18 g → 20 g` of an ingredient, or a line that came or went. */
export interface RecipeChange {
  readonly kind: 'changed' | 'added' | 'removed'
  readonly ingredient: string
  readonly detail: string
}

/** A line as it is compared: the quantity in thousandths of the base unit, the service modes in words. */
interface Line {
  readonly ingredientId: string
  readonly name: string
  readonly milli: bigint
  readonly unit: BaseUnit
  readonly modes: string
}

const EVERY_MODE = modesText([])

const quantityOf = (line: Line) => formatQuantity(line.milli, line.unit)
/** `18 g`, and `1 cái · Mang đi` for a line that is not for every service mode. */
const textOf = (line: Line) => (line.modes === EVERY_MODE ? quantityOf(line) : `${quantityOf(line)} · ${line.modes}`)

function changeText(before: Line, after: Line): string {
  if (before.modes === after.modes) return `${quantityOf(before)} → ${textOf(after)}`
  return `${quantityOf(before)} · ${before.modes} → ${quantityOf(after)} · ${after.modes}`
}

/** Which line of an ingredient became which: the same one, else the one for the same modes, else the same quantity, else any. */
const PAIRINGS: readonly ((before: Line, after: Line) => boolean)[] = [
  (before, after) => before.modes === after.modes && before.milli === after.milli,
  (before, after) => before.modes === after.modes,
  (before, after) => before.milli === after.milli,
  () => true,
]

/**
 * What publishing `lines` changes about `recipe` (none for a first version): changed lines, then new ones, then removed
 * ones. Units and the order of the lines are no difference: they consume the same stock.
 */
export function recipeChanges(
  recipe: Recipe | null | undefined,
  lines: readonly LineInput[],
  ingredients: ReadonlyMap<string, Ingredient>,
): RecipeChange[] {
  let before = (recipe?.lines ?? []).map((line): Line => ({
    ingredientId: line.ingredientId,
    name: line.ingredientName,
    milli: line.quantity?.milli ?? 0n,
    unit: line.baseUnit,
    modes: modesText(line.serviceModes),
  }))
  const after = lines.flatMap((line): Line[] => {
    const ingredient = ingredients.get(line.ingredientId)
    if (!ingredient) return []
    return [
      {
        ingredientId: ingredient.id,
        name: ingredient.name,
        milli: toBaseMilli(line.quantity.milli, line.unit),
        unit: ingredient.baseUnit,
        modes: modesText(line.serviceModes),
      },
    ]
  })
  const changed: RecipeChange[] = []
  for (const [step, matches] of PAIRINGS.entries()) {
    before = before.filter((old) => {
      const index = after.findIndex((line) => line.ingredientId === old.ingredientId && matches(old, line))
      const [line] = index < 0 ? [] : after.splice(index, 1)
      if (line && step > 0) changed.push({ kind: 'changed', ingredient: line.name, detail: changeText(old, line) })
      return !line
    })
  }
  return [
    ...changed,
    ...after.map((line): RecipeChange => ({ kind: 'added', ingredient: line.name, detail: textOf(line) })),
    ...before.map((line): RecipeChange => ({ kind: 'removed', ingredient: line.name, detail: textOf(line) })),
  ]
}

const KINDS = {
  changed: { label: 'Đổi', color: 'processing' },
  added: { label: 'Thêm', color: 'success' },
  removed: { label: 'Bỏ', color: 'error' },
} as const

/** The changes a publish would make, to be read before it is confirmed. A long list scrolls, also from the keyboard. */
@Component({
  selector: 'vs-recipe-changes',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzTagModule],
  host: { class: 'block' },
  template: `
    <p id="recipe-changes-label" class="m-0 mb-1 text-label-md text-muted">{{ label() }}</p>
    <ul
      class="m-0 max-h-[40svh] list-none divide-y divide-border overflow-y-auto rounded-md border border-border p-0"
      aria-labelledby="recipe-changes-label"
      [attr.tabindex]="changes().length > 4 ? 0 : null"
    >
      @for (change of changes(); track $index) {
        <li class="flex items-start gap-2 px-3 py-2 text-body-md">
          <nz-tag class="m-0 w-12 shrink-0 text-center" [nzColor]="kinds[change.kind].color">{{ kinds[change.kind].label }}</nz-tag>
          <span class="min-w-0 break-words tabular-nums"
            ><span class="text-label-lg text-foreground">{{ change.ingredient }}:</span> {{ change.detail }}</span
          >
        </li>
      }
    </ul>
  `,
})
export class RecipeChanges {
  readonly changes = input.required<readonly RecipeChange[]>()
  /** What the changes are compared with. */
  readonly label = input.required<string>()
  protected readonly kinds = KINDS
}
