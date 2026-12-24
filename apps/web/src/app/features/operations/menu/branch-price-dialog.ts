import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal, untracked } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { formatVnd, parseVnd } from '../../../core/operations/values'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { Dialog } from '../../../shared/ui/dialog'
import { describedBy, FormFieldFrame } from '../../../shared/ui/form-field'
import { injectMenuCommand } from './menu-command'
import { MAX_MENU_PRICE_VND, PRICE_ERROR } from './priced-rows'

/** The size whose branch price is being set. */
export interface PriceTarget {
  branchId: string
  variantId: string
  /** "Cà phê sữa · M". */
  label: string
  defaultVnd: bigint
  /** The branch's own price, if it has one. */
  branchVnd?: bigint
}

/** The branch price command of a page, owned by the page so a retry after a lost answer keeps its key. */
export function injectBranchPriceCommand() {
  return injectMenuCommand(MenuService.method.setBranchVariantPrice)
}

export type BranchPriceCommand = ReturnType<typeof injectBranchPriceCommand>

/**
 * Setting a size's price at one branch (SetBranchVariantPrice), or removing it so the default applies again (the request
 * without a price). The price is kept while the item is not listed, so listing it again restores it.
 */
@Component({
  selector: 'vs-branch-price-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, NzButtonModule, NzInputModule, ErrorAlert, Dialog, FormFieldFrame],
  template: `
    <vs-dialog
      #dialog
      [open]="!!target()"
      [title]="'Giá tại chi nhánh: ' + (target()?.label ?? '')"
      description="Giá riêng của chi nhánh thay cho giá mặc định khi thêm món vào đơn. Đơn đã có giữ giá lúc thêm."
      [busy]="command().mutation.isPending()"
      (closed)="closed.emit()"
    >
      <form id="branch-price-form" novalidate class="space-y-4" (submit)="$event.preventDefault(); save()">
        @if (command().mutation.error()) {
          <vs-error-alert [error]="command().mutation.error()" />
        }
        <vs-form-field label="Giá tại chi nhánh (VND)" for="branch-price" [required]="true" [error]="error()" [hint]="hint()">
          <input
            nz-input
            id="branch-price"
            name="price"
            inputmode="numeric"
            autocomplete="off"
            class="w-48 text-right tabular-nums"
            [ngModel]="price()"
            (ngModelChange)="price.set($event)"
            [attr.aria-invalid]="!!error()"
            [attr.aria-describedby]="describedBy('branch-price', error(), hint())"
          />
        </vs-form-field>
      </form>
      <ng-container vsDialogActions>
        <button nz-button type="button" (click)="dialog.close()">Hủy</button>
        @if (target()?.branchVnd !== undefined) {
          <button nz-button type="button" [disabled]="command().mutation.isPending()" (click)="send(undefined)">Dùng giá mặc định</button>
        }
        <button nz-button nzType="primary" type="submit" form="branch-price-form" [nzLoading]="command().mutation.isPending()">
          Lưu giá
        </button>
      </ng-container>
    </vs-dialog>
  `,
})
export class BranchPriceDialog {
  readonly target = input<PriceTarget>()
  readonly command = input.required<BranchPriceCommand>()
  readonly closed = output()
  protected readonly describedBy = describedBy
  protected readonly price = signal('')
  private readonly submitted = signal(false)
  /** The default price, and whether this size follows it or has a price of its own. */
  protected readonly hint = computed(() => {
    const target = this.target()
    const state =
      target?.branchVnd === undefined
        ? 'Cỡ này đang theo giá mặc định và đổi theo khi giá đó thay đổi.'
        : 'Cỡ này đang có giá riêng nên không đổi theo giá mặc định.'
    return `Giá mặc định: ${formatVnd(target?.defaultVnd)}. ${state}`
  })
  protected readonly error = computed(() =>
    this.submitted() && parseVnd(this.price(), MAX_MENU_PRICE_VND) === null ? PRICE_ERROR : undefined,
  )

  constructor() {
    // Each opening starts from the price in force at the branch.
    effect(() => {
      const target = this.target()
      untracked(() => {
        this.price.set(target ? formatVnd(target.branchVnd ?? target.defaultVnd) : '')
        this.submitted.set(false)
        this.command().mutation.reset()
      })
    })
  }

  protected save(): void {
    this.submitted.set(true)
    const price = parseVnd(this.price(), MAX_MENU_PRICE_VND)
    if (price !== null) void this.send(price)
  }

  protected async send(priceVnd: bigint | undefined): Promise<void> {
    const target = this.target()
    if (!target || this.command().mutation.isPending()) return
    const input = { branchId: target.branchId, variantId: target.variantId, ...(priceVnd === undefined ? {} : { priceVnd }) }
    const done = priceVnd === undefined ? 'Đã dùng lại giá mặc định.' : 'Đã lưu giá tại chi nhánh.'
    if (await this.command().run(input, done)) this.closed.emit()
  }
}
