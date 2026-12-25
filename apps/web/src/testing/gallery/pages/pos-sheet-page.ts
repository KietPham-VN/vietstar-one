import { ChangeDetectionStrategy, Component, signal } from '@angular/core'
import { create } from '@bufbuild/protobuf'
import { type BranchMenuItem, BranchMenuItemSchema } from '@vietstar/api-client/operations/menu'
import { formatVnd } from '../../../app/core/operations/values'
import { AddItemDialog } from '../../../app/features/pos/add-item-dialog'

const ITEMS = [
  create(BranchMenuItemSchema, {
    itemId: 'i-1',
    name: 'Cà phê sữa đá pha máy hạt rang đậm',
    variants: [
      { variantId: 'v-1', name: 'M', priceVnd: 35_000n },
      { variantId: 'v-2', name: 'L', priceVnd: 42_000n },
    ],
    modifierGroups: [
      {
        groupId: 'g-1',
        name: 'Đường',
        minSelected: 1,
        maxSelected: 1,
        modifiers: [
          { modifierId: 'm-1', name: 'Bình thường' },
          { modifierId: 'm-2', name: 'Ít đường' },
        ],
      },
      {
        groupId: 'g-2',
        name: 'Topping',
        minSelected: 0,
        maxSelected: 2,
        modifiers: [
          { modifierId: 'm-3', name: 'Kem phô mai', priceVnd: 12_000n },
          { modifierId: 'm-4', name: 'Thạch cà phê', priceVnd: 8_000n, soldOut: true },
        ],
      },
    ],
  }),
  create(BranchMenuItemSchema, { itemId: 'i-2', name: 'Bạc xỉu', variants: [{ variantId: 'v-3', priceVnd: 38_000n }] }),
]

/** The POS's add-item sheet, opened from tiles as on the order screen (features/pos/order-screen.ts). */
@Component({
  selector: 'vs-gallery-pos-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddItemDialog],
  host: { class: 'vs-pos block min-h-svh bg-background p-4 text-foreground' },
  template: `
    <main id="main" class="space-y-section">
      <h1 class="text-headline-lg">Chọn món</h1>
      <ul class="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-pos-gap" aria-label="Món">
        @for (item of items; track item.itemId) {
          <li class="flex min-h-pos-tile">
            <button
              type="button"
              class="flex flex-1 flex-col justify-between rounded-md border border-border bg-surface p-3 text-left hover:border-border-strong active:bg-surface-subtle"
              [attr.data-testid]="'tile-' + item.itemId"
              (click)="chosen.set(item)"
            >
              <span class="text-label-lg">{{ item.name }}</span>
              <span class="text-muted tabular-nums">{{ vnd(item.variants[0]?.priceVnd) }}</span>
            </button>
          </li>
        }
      </ul>
    </main>
    <vs-add-item-dialog [open]="!!chosen()" [item]="chosen()" (added)="chosen.set(undefined)" (closed)="chosen.set(undefined)" />
  `,
})
export class PosSheetPage {
  protected readonly items = ITEMS
  protected readonly chosen = signal<BranchMenuItem | undefined>(undefined)
  protected readonly vnd = formatVnd
}
