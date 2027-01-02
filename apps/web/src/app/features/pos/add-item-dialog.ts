import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal, untracked } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Code } from '@connectrpc/connect'
import { LucideMinus, LucidePlus } from '@lucide/angular'
import type { BranchMenuItem } from '@vietstar/api-client/operations/menu'
import { formatVnd } from '../../core/operations/values'
import { ErrorAlert } from '../../shared/ui/alerts'
import { Dialog } from '../../shared/ui/dialog'
import { choiceProblem, ModifierPicker, previewUnitPrice } from './modifier-choice'

export const MAX_LINE_QUANTITY = 99
export const MAX_NOTE = 140

/** What the cashier confirmed. */
export interface AddItem {
  variantId: string
  quantity: number
  note: string
  modifierIds: string[]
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
 * Adding an item to the order: size, modifiers within each group's limits, quantity (1 by default, 1 to 99) and an
 * optional note, confirmed before the line is sent, because a line cannot be changed or removed yet (06.5). Focus starts
 * on the chosen size, or on the heading, never on the add button: a second or held Enter, or the second tap of a double
 * tap on the tile, adds nothing. The prices shown are a reference; the server prices the line.
 */
@Component({
  selector: 'vs-add-item-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, LucideMinus, LucidePlus, Dialog, ErrorAlert, ModifierPicker],
  template: `
    <vs-dialog
      #dialog
      [open]="open()"
      [title]="item()?.name ?? ''"
      scope="vs-pos"
      [sheet]="sheet()"
      [busy]="pending()"
      [autoFocus]="sizeKnown() ? '#add-item-form [aria-pressed=true]' : 'first-heading'"
      width="w-[min(36rem,calc(100vw-2rem))]"
      (closed)="closed.emit()"
    >
      @if (item(); as current) {
        <form
          id="add-item-form"
          novalidate
          class="space-y-5"
          (submit)="$event.preventDefault(); submit()"
          (keydown.enter)="ignoreHeld($event)"
        >
          @if (sizeShown()) {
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
          @if (current.modifierGroups.length > 0) {
            <vs-modifier-picker [groups]="current.modifierGroups" [(chosen)]="chosen" />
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
          @if (error()) {
            <vs-error-alert [error]="error()" [overrides]="overrides" />
          }
        </form>
      }
      <ng-container vsDialogActions>
        @if (price(); as p) {
          <dl class="m-0 flex w-full flex-wrap items-baseline justify-between gap-x-4 tabular-nums" data-testid="line-preview">
            <div class="flex gap-2" data-testid="unit-preview">
              <dt class="text-muted">Đơn giá{{ p.size }}:</dt>
              <dd class="text-label-lg">{{ vnd(p.unit) }}</dd>
            </div>
            <div class="flex gap-2">
              <dt class="text-muted">Tạm tính ({{ quantity() }} × {{ vnd(p.unit) }}):</dt>
              <dd class="text-label-lg">{{ vnd(p.line) }}</dd>
            </div>
          </dl>
        }
        <p id="add-item-warning" class="m-0 w-full text-body-sm text-muted">
          @if (price()) {
            Tạm tính chỉ để tham khảo, hệ thống tính giá khi thêm.
          }
          <span class="font-medium text-foreground">Món đã thêm vào đơn chưa sửa hay xóa được.</span>
        </p>
        @if (problem(); as reason) {
          <p id="add-item-reason" class="m-0 mr-auto self-center text-body-sm text-muted">{{ reason }}</p>
        }
        <button type="button" class="vs-button vs-button-secondary" (click)="dialog.close()">Hủy</button>
        <button
          id="add-item-submit"
          type="submit"
          form="add-item-form"
          class="vs-button vs-button-primary min-w-1/2 flex-1"
          [disabled]="!size() || !!problem() || pending()"
          [attr.aria-busy]="pending()"
          [attr.aria-describedby]="problem() ? 'add-item-reason add-item-warning' : 'add-item-warning'"
          (keydown.enter)="ignoreHeld($event)"
          (click)="ignoreDoubleTap($event)"
        >
          @if (pending()) {
            <span class="vs-spinner" aria-hidden="true"></span>
          }
          <span class="truncate max-md:whitespace-normal">{{ submitLabel() }}</span>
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
  /** A phone: the dialog fills the screen. */
  readonly sheet = input(false)
  readonly pending = input(false)
  readonly error = input<unknown>()
  readonly added = output<AddItem>()
  readonly closed = output()

  protected readonly vnd = formatVnd
  protected readonly max = MAX_LINE_QUANTITY
  protected readonly maxNote = MAX_NOTE
  protected readonly overrides = {
    [Code.FailedPrecondition]: 'Không thêm được: đơn đã thanh toán, món hoặc tùy chọn đã hết hàng hay không còn bán, hoặc ca đã thay đổi.',
  }
  protected readonly size = signal<string | undefined>(undefined)
  protected readonly quantity = signal(1)
  protected readonly note = signal('')
  protected readonly chosen = signal<string[]>([])
  /** Why the line cannot be added yet: a group below its minimum. */
  protected readonly problem = computed(() => choiceProblem(this.item()?.modifierGroups ?? [], this.chosen()))
  protected readonly sizeShown = computed(() => {
    const variants = this.item()?.variants ?? []
    return variants.length > 1 || !!variants[0]?.name
  })
  /** The sheet opens with a size chosen and its button on screen. */
  protected readonly sizeKnown = computed(() => {
    const item = this.item()
    return !!item && this.sizeShown() && initialSize(item, this.tapped()) !== undefined
  })
  /**
   * The unit price with the chosen modifiers and its multiple by the quantity, once a size is chosen: a reference
   * labelled as such, before any discount. The server prices the line and the order (BR-POS-022).
   */
  protected readonly price = computed(() => {
    const item = this.item()
    const variant = item?.variants.find((v) => v.variantId === this.size())
    if (!item || !variant) return undefined
    const unit = previewUnitPrice(variant.priceVnd, item.modifierGroups, this.chosen())
    return { size: variant.name ? ` cỡ ${variant.name}` : '', unit, line: unit * BigInt(this.quantity()) }
  })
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
        this.chosen.set([])
      })
    })
  }

  protected step(by: number): void {
    this.quantity.update((q) => Math.min(MAX_LINE_QUANTITY, Math.max(1, q + by)))
  }

  /** A held Enter repeats: only its first press counts. */
  protected ignoreHeld(event: Event): void {
    if (event instanceof KeyboardEvent && event.repeat) event.preventDefault()
  }

  /** The later taps of a quick series (`detail` counts them) may have started on the tile under the sheet. */
  protected ignoreDoubleTap(event: MouseEvent): void {
    if (event.detail > 1) event.preventDefault()
  }

  protected submit(): void {
    const variantId = this.size()
    if (!variantId || this.problem() || this.pending()) return
    const note = this.note().trim().slice(0, MAX_NOTE)
    this.added.emit({ variantId, quantity: this.quantity(), note, modifierIds: this.chosen() })
  }
}
