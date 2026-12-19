import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal, untracked } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Code } from '@connectrpc/connect'
import { LucideMinus, LucidePlus } from '@lucide/angular'
import type { BranchMenuItem } from '@vietstar/api-client/operations/menu'
import { formatVnd } from '../../core/operations/values'
import { ErrorAlert } from '../../shared/ui/alerts'
import { Dialog } from '../../shared/ui/dialog'

export const MAX_LINE_QUANTITY = 99
export const MAX_NOTE = 140

/** What the cashier confirmed. */
export interface AddItem {
  variantId: string
  quantity: number
  note: string
}

/**
 * The size an item opens with: the size the cashier tapped, or the only size. With several sizes and none tapped,
 * nothing is chosen, so a size is never guessed.
 */
export function initialSize(item: BranchMenuItem, tapped: string | undefined): string | undefined {
  if (tapped && item.variants.some((variant) => variant.variantId === tapped)) return tapped
  return item.variants.length === 1 ? item.variants[0]?.variantId : undefined
}

/**
 * Adding an item to the order: size, quantity (1 by default, 1 to 99) and an optional note, confirmed before the line
 * is sent, because a line cannot be changed or removed yet (06.5). With the size known, the add button has focus, so
 * a routine sale is one more tap or Enter.
 */
@Component({
  selector: 'vs-add-item-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, LucideMinus, LucidePlus, Dialog, ErrorAlert],
  template: `
    <vs-dialog
      #dialog
      [open]="open()"
      [title]="item()?.name ?? ''"
      scope="vs-pos"
      [busy]="pending()"
      [autoFocus]="size() ? '#add-item-submit' : 'first-tabbable'"
      width="w-[min(36rem,calc(100vw-2rem))]"
      (closed)="closed.emit()"
    >
      @if (item(); as current) {
        <form id="add-item-form" novalidate class="space-y-5" (submit)="$event.preventDefault(); submit()">
          @if (current.variants.length > 1 || current.variants[0]?.name) {
            <fieldset>
              <legend class="mb-2 text-label-lg">Cỡ</legend>
              <div class="flex flex-wrap gap-pos-gap">
                @for (variant of current.variants; track variant.variantId) {
                  <button
                    type="button"
                    class="vs-button min-w-28 border tabular-nums"
                    [class]="
                      size() === variant.variantId
                        ? 'border-primary bg-primary-container text-on-primary-container'
                        : 'border-border-strong bg-surface text-foreground'
                    "
                    [attr.aria-pressed]="size() === variant.variantId"
                    (click)="size.set(variant.variantId)"
                  >
                    <span class="font-semibold">{{ variant.name }}</span> {{ vnd(variant.priceVnd) }}
                  </button>
                }
              </div>
            </fieldset>
          }
          <div>
            <span id="add-item-quantity-label" class="mb-2 block text-label-lg">Số lượng</span>
            <div class="flex items-center gap-pos-gap" role="group" aria-labelledby="add-item-quantity-label">
              <button
                type="button"
                class="vs-button vs-button-secondary w-control px-0"
                aria-label="Bớt một"
                [disabled]="quantity() <= 1"
                (click)="step(-1)"
              >
                <svg lucideMinus aria-hidden="true"></svg>
              </button>
              <output class="w-16 text-center text-headline-md tabular-nums" aria-live="polite">{{ quantity() }}</output>
              <button
                type="button"
                class="vs-button vs-button-secondary w-control px-0"
                aria-label="Thêm một"
                [disabled]="quantity() >= max"
                (click)="step(1)"
              >
                <svg lucidePlus aria-hidden="true"></svg>
              </button>
            </div>
          </div>
          <div>
            <label for="add-item-note" class="mb-2 block text-label-lg">Ghi chú (không bắt buộc)</label>
            <input
              id="add-item-note"
              name="note"
              autocomplete="off"
              [maxlength]="maxNote"
              class="h-control w-full rounded-sm border border-border-strong bg-surface px-3"
              placeholder="Ví dụ: ít đá"
              [ngModel]="note()"
              (ngModelChange)="note.set($event)"
            />
          </div>
          <p class="text-body-sm text-muted">Kiểm tra trước khi thêm: món đã thêm vào đơn chưa sửa hay xóa được.</p>
          @if (error()) {
            <vs-error-alert [error]="error()" [overrides]="overrides" />
          }
        </form>
      }
      <ng-container vsDialogActions>
        <button type="button" class="vs-button vs-button-secondary" (click)="dialog.close()">Hủy</button>
        <button
          id="add-item-submit"
          type="submit"
          form="add-item-form"
          class="vs-button vs-button-primary"
          [disabled]="!size() || pending()"
          [attr.aria-busy]="pending()"
        >
          @if (pending()) {
            <span class="vs-spinner" aria-hidden="true"></span>
          }
          {{ submitLabel() }}
        </button>
      </ng-container>
    </vs-dialog>
  `,
})
export class AddItemDialog {
  readonly item = input<BranchMenuItem>()
  /** The size tapped on the tile, if any. */
  readonly tapped = input<string>()
  readonly open = input.required<boolean>()
  readonly pending = input(false)
  readonly error = input<unknown>()
  readonly added = output<AddItem>()
  readonly closed = output()

  protected readonly vnd = formatVnd
  protected readonly max = MAX_LINE_QUANTITY
  protected readonly maxNote = MAX_NOTE
  protected readonly overrides = {
    [Code.FailedPrecondition]: 'Không thêm được: đơn đã thanh toán, món không còn bán tại chi nhánh, hoặc ca đã thay đổi.',
  }
  protected readonly size = signal<string | undefined>(undefined)
  protected readonly quantity = signal(1)
  protected readonly note = signal('')
  protected readonly submitLabel = computed(() => {
    const item = this.item()
    const variant = item?.variants.find((v) => v.variantId === this.size())
    if (!item || !variant) return 'Chọn cỡ để thêm'
    const sizeName = variant.name ? ` · ${variant.name}` : ''
    return `Thêm ${this.quantity()} × ${item.name}${sizeName}`
  })

  constructor() {
    // Every opening starts from the defaults: quantity 1, no note, the size only when unambiguous.
    effect(() => {
      const open = this.open()
      const item = this.item()
      const tapped = this.tapped()
      if (!open || !item) return
      untracked(() => {
        this.size.set(initialSize(item, tapped))
        this.quantity.set(1)
        this.note.set('')
      })
    })
  }

  protected step(by: number): void {
    this.quantity.update((q) => Math.min(MAX_LINE_QUANTITY, Math.max(1, q + by)))
  }

  protected submit(): void {
    const variantId = this.size()
    if (!variantId || this.pending()) return
    this.added.emit({ variantId, quantity: this.quantity(), note: this.note().trim().slice(0, MAX_NOTE) })
  }
}
