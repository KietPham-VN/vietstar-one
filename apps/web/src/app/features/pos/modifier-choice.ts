import { ChangeDetectionStrategy, Component, input, model } from '@angular/core'
import type { BranchMenuModifierGroup } from '@vietstar/api-client/operations/menu'
import type { OrderLine } from '@vietstar/api-client/operations/orders'
import { formatVnd } from '../../core/operations/values'
import { PosTag } from './pos-tags'

type Group = Pick<BranchMenuModifierGroup, 'groupId' | 'name' | 'minSelected' | 'maxSelected' | 'modifiers'>

/** `Ít đường, Trân châu`: the modifiers of an order line; empty without any. */
export function modifierNames(line: Pick<OrderLine, 'modifiers'>): string {
  return line.modifiers.map((modifier) => modifier.name).join(', ')
}

/** How many modifiers of the group a line takes, in the cashier's words. */
export function choiceRule(group: Pick<Group, 'minSelected' | 'maxSelected'>): string {
  const { minSelected: min, maxSelected: max } = group
  if (min === 0) return max === 1 ? 'Không bắt buộc, chọn 1' : `Không bắt buộc, tối đa ${max}`
  return min === max ? `Bắt buộc, chọn ${max}` : `Chọn từ ${min} đến ${max}`
}

function inGroup(group: Group, chosen: readonly string[]): string[] {
  const ids = new Set(group.modifiers.map((modifier) => modifier.modifierId))
  return chosen.filter((id) => ids.has(id))
}

/**
 * The choice after tapping `modifierId` of `group`: with a maximum of 1 it replaces the group's choice ("Không chọn"
 * clears an optional one); otherwise it is added up to the maximum, or removed when tapped again.
 */
export function toggleModifier(chosen: readonly string[], group: Group, modifierId: string): string[] {
  const mine = inGroup(group, chosen)
  const others = chosen.filter((id) => !mine.includes(id))
  if (mine.includes(modifierId)) return group.maxSelected === 1 ? [...chosen] : chosen.filter((id) => id !== modifierId)
  if (group.maxSelected === 1) return [...others, modifierId]
  return mine.length < group.maxSelected ? [...chosen, modifierId] : [...chosen]
}

/** Why the choice cannot be sent yet: the first group below its minimum, or none. */
export function choiceProblem(groups: readonly Group[], chosen: readonly string[]): string | undefined {
  const short = groups.find((group) => inGroup(group, chosen).length < group.minSelected)
  return short && `Chọn ${short.name}: ít nhất ${short.minSelected}.`
}

/** The unit price with the chosen modifiers, as a preview: the server prices the line when it is added. */
export function previewUnitPrice(sizePrice: bigint, groups: readonly Group[], chosen: readonly string[]): bigint {
  const prices = new Map(groups.flatMap((group) => group.modifiers.map((modifier) => [modifier.modifierId, modifier.priceVnd] as const)))
  return chosen.reduce((sum, id) => sum + (prices.get(id) ?? 0n), sizePrice)
}

/**
 * The modifier groups of an item in the add-item sheet: one choice for a group of at most 1 (radio buttons, with "Không
 * chọn" when optional), check boxes up to the maximum otherwise. A sold-out modifier is disabled and tagged.
 */
@Component({
  selector: 'vs-modifier-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PosTag],
  host: { class: 'block space-y-4' },
  template: `
    @for (group of groups(); track group.groupId) {
      <fieldset>
        <legend class="mb-2 text-label-lg">{{ group.name }} <span class="font-normal text-muted">· {{ rule(group) }}</span></legend>
        <div class="flex flex-wrap gap-pos-gap">
          @if (group.maxSelected === 1 && group.minSelected === 0) {
            <label class="flex h-control cursor-pointer items-center gap-2 rounded-sm border border-border-strong bg-surface px-3">
              <input
                type="radio"
                class="vs-native-checkbox mt-0"
                [name]="'group-' + group.groupId"
                [checked]="count(group) === 0"
                (change)="clear(group)"
              />
              Không chọn
            </label>
          }
          @for (modifier of group.modifiers; track modifier.modifierId) {
            <label
              class="flex h-control items-center gap-2 rounded-sm border px-3 tabular-nums"
              [class]="
                chosen().includes(modifier.modifierId)
                  ? 'border-primary bg-primary-container text-on-primary-container'
                  : 'border-border-strong bg-surface text-foreground'
              "
            >
              <input
                [type]="group.maxSelected === 1 ? 'radio' : 'checkbox'"
                class="vs-native-checkbox mt-0"
                [name]="'group-' + group.groupId"
                [checked]="chosen().includes(modifier.modifierId)"
                [disabled]="
                  modifier.soldOut ||
                  (!chosen().includes(modifier.modifierId) && group.maxSelected > 1 && count(group) >= group.maxSelected)
                "
                (change)="tap(group, modifier.modifierId)"
              />
              {{ modifier.name }}
              @if (modifier.priceVnd > free) {
                <span class="text-muted">+{{ vnd(modifier.priceVnd) }}</span>
              }
              @if (modifier.soldOut) {
                <vs-pos-tag text="Hết hàng" tone="warning" icon="alert" />
              }
            </label>
          }
        </div>
      </fieldset>
    }
  `,
})
export class ModifierPicker {
  readonly groups = input.required<readonly Group[]>()
  /** The chosen modifier ids, across the groups. */
  readonly chosen = model.required<string[]>()
  protected readonly vnd = formatVnd
  protected readonly rule = choiceRule
  protected readonly free = 0n

  protected count(group: Group): number {
    return inGroup(group, this.chosen()).length
  }

  protected tap(group: Group, modifierId: string): void {
    this.chosen.set(toggleModifier(this.chosen(), group, modifierId))
  }

  protected clear(group: Group): void {
    const mine = inGroup(group, this.chosen())
    this.chosen.set(this.chosen().filter((id) => !mine.includes(id)))
  }
}
