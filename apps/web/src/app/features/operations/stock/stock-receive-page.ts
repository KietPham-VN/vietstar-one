import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  type ElementRef,
  inject,
  Injector,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core'
import { FormsModule } from '@angular/forms'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code } from '@connectrpc/connect'
import { Router, RouterLink } from '@angular/router'
import { InventoryService } from '@vietstar/api-client/operations/inventory'
import { NzAlertModule } from 'ng-zorro-antd/alert'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzMessageService } from 'ng-zorro-antd/message'
import { fingerprintOf, IdempotencyKeys } from '../../../core/forms/idempotency'
import { askBeforeLeavingEntry } from '../../../core/forms/unsaved-changes'
import { receiveTimeText } from '../../../core/operations/receive-time'
import { baseUnitLabel, formatMilli, parseQuantity, parseUnitCost } from '../../../core/operations/values'
import { P } from '../../../core/identity/permissions'
import { workingBranch } from '../../../core/operations/working-branch'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { DateTimePicker, readDateTime } from '../../../shared/ui/date-time-picker'
import { injectFocusMistake } from '../../../shared/ui/focus-mistake'
import { describedBy, FormFieldFrame } from '../../../shared/ui/form-field'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { combineQueries, QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { injectBranches } from '../shared/operations-data'
import { optionalTextError, QUANTITY_ERROR } from '../shared/validation'
import { localInputValue, receiptBaseMilli, receiptSummary, receiptUnits } from './receipt-unit'

const UNANSWERED = 'Chưa nhận được trả lời, nên chưa rõ hàng đã được ghi nhận hay chưa. Gửi lại đúng nội dung này sẽ không bị ghi trùng.'

/**
 * Records a delivery into a branch's stock (ReceiveStock), in the unit and at the price on the supplier's document: a
 * standard unit or a pack unit of the ingredient, whose quantity counts packs and whose cost is per pack. One receipt
 * is one ingredient; the next one of the same document can follow at once, with what the document says kept.
 */
@Component({
  selector: 'vs-stock-receive-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    NzAlertModule,
    NzButtonModule,
    NzInputModule,
    DateTimePicker,
    ErrorAlert,
    FormFieldFrame,
    PageHeader,
    Panel,
    QueryState,
    EmptyState,
  ],
  template: `
    <vs-page-header title="Nhập kho" description="Ghi nhận hàng nhận vào kho của chi nhánh theo chứng từ của nhà cung cấp." />
    <vs-query-state [query]="loading">
      <ng-template>
        @if (choice().unavailable; as code) {
          <nz-alert
            class="mb-4 block max-w-3xl"
            nzType="warning"
            nzShowIcon
            [nzMessage]="'Không thể nhập kho tại chi nhánh ' + code"
            nzDescription="Chi nhánh không tồn tại, đã ngừng hoạt động hoặc bạn không có quyền nhập kho tại đó. Chọn chi nhánh khác bên dưới."
            role="alert"
          />
        }
        @if (activeBranches().length === 0) {
          <vs-empty-state
            title="Không có chi nhánh để nhập kho"
            description="Bạn chưa có quyền nhập kho tại chi nhánh nào đang hoạt động. Liên hệ quản trị viên để được phân quyền."
          />
        } @else if (ingredients().length === 0) {
          <vs-empty-state title="Chưa nhập kho được" description="Cần có ít nhất một nguyên liệu đang dùng." />
        } @else {
          <vs-panel title="Phiếu nhập" class="max-w-3xl">
            <form novalidate (submit)="$event.preventDefault(); save('leave')">
              <fieldset class="min-w-0 space-y-4 p-4" [disabled]="!!saving()">
                @if (receive.error()) {
                  <vs-error-alert [error]="receive.error()" [overrides]="overrides" />
                }
                <div class="grid gap-4 sm:grid-cols-2">
                  <vs-form-field label="Chi nhánh" for="receipt-branch" [required]="true" [error]="shown()['branch']">
                    <select
                      id="receipt-branch"
                      name="branch"
                      class="vs-native-select w-full"
                      [ngModel]="branchId()"
                      (ngModelChange)="branchId.set($event)"
                      [attr.aria-invalid]="!!shown()['branch']"
                      [attr.aria-describedby]="describedBy('receipt-branch', shown()['branch'])"
                    >
                      <option value="" disabled>Chọn chi nhánh</option>
                      @for (b of activeBranches(); track b.id) {
                        <option [value]="b.id">{{ b.code }} · {{ b.name }}</option>
                      }
                    </select>
                  </vs-form-field>
                  <vs-form-field label="Nguyên liệu" for="receipt-ingredient" [required]="true" [error]="shown()['ingredient']">
                    <select
                      #ingredientField
                      id="receipt-ingredient"
                      name="ingredient"
                      class="vs-native-select w-full"
                      [ngModel]="ingredientId()"
                      (ngModelChange)="setIngredient($event)"
                      [attr.aria-invalid]="!!shown()['ingredient']"
                      [attr.aria-describedby]="describedBy('receipt-ingredient', shown()['ingredient'])"
                    >
                      <option value="">Chọn nguyên liệu</option>
                      @for (i of ingredients(); track i.id) {
                        <option [value]="i.id">{{ i.name }} ({{ base(i.baseUnit) }})</option>
                      }
                    </select>
                  </vs-form-field>
                  <!-- The unit gives the quantity and the price their meaning: chosen first, on a line that fits a long pack name. -->
                  <fieldset class="grid gap-4 border-y border-border py-4 sm:col-span-2 sm:grid-cols-2">
                    <legend class="sr-only">Đơn vị, số lượng và đơn giá</legend>
                    <vs-form-field
                      class="sm:col-span-2"
                      label="Đơn vị"
                      for="receipt-unit"
                      [required]="true"
                      [error]="shown()['unit']"
                      [hint]="unitHint()"
                    >
                      <select
                        id="receipt-unit"
                        name="unit"
                        class="vs-native-select w-full"
                        [disabled]="units().length === 0"
                        [ngModel]="unitKey()"
                        (ngModelChange)="setUnit($event)"
                        [attr.aria-invalid]="!!shown()['unit']"
                        [attr.aria-describedby]="describedBy('receipt-unit', shown()['unit'], unitHint())"
                      >
                        <option value="" disabled>Chọn đơn vị</option>
                        @for (u of units(); track u.key) {
                          <option [value]="u.key">{{ u.label }}</option>
                        }
                      </select>
                    </vs-form-field>
                    <vs-form-field
                      label="Số lượng"
                      for="receipt-quantity"
                      [required]="true"
                      [error]="shown()['quantity']"
                      [hint]="summary()"
                    >
                      <input
                        nz-input
                        id="receipt-quantity"
                        name="quantity"
                        inputmode="decimal"
                        autocomplete="off"
                        class="text-right tabular-nums"
                        [ngModel]="quantity()"
                        (ngModelChange)="quantity.set($event)"
                        [attr.aria-invalid]="!!shown()['quantity']"
                        [attr.aria-describedby]="describedBy('receipt-quantity', shown()['quantity'], summary())"
                      />
                    </vs-form-field>
                    <vs-form-field
                      [label]="'Đơn giá (VND / ' + (selectedUnit()?.label || 'đơn vị') + ')'"
                      for="receipt-cost"
                      [required]="true"
                      [error]="shown()['cost']"
                      [hint]="costHint()"
                    >
                      <input
                        nz-input
                        id="receipt-cost"
                        name="cost"
                        inputmode="decimal"
                        autocomplete="off"
                        class="text-right tabular-nums"
                        [disabled]="!selectedUnit()"
                        [ngModel]="cost()"
                        (ngModelChange)="cost.set($event); costCleared.set(false)"
                        [attr.aria-invalid]="!!shown()['cost']"
                        [attr.aria-describedby]="describedBy('receipt-cost', shown()['cost'], costHint())"
                      />
                    </vs-form-field>
                  </fieldset>
                  <vs-form-field label="Thời điểm nhận hàng" for="receipt-at" [required]="true" [error]="shown()['at']" [hint]="timeText()">
                    <vs-date-time-picker
                      controlId="receipt-at"
                      timeLabel="Giờ nhận hàng"
                      [max]="now()"
                      [disabled]="!!saving()"
                      [(value)]="receivedAt"
                      [invalid]="!!shown()['at']"
                      [describedBy]="describedBy('receipt-at', shown()['at'], timeText())"
                    />
                  </vs-form-field>
                  <vs-form-field label="Số chứng từ" for="receipt-reference" [error]="shown()['reference']">
                    <input
                      nz-input
                      id="receipt-reference"
                      name="reference"
                      autocomplete="off"
                      maxlength="60"
                      [ngModel]="reference()"
                      (ngModelChange)="reference.set($event)"
                      [attr.aria-invalid]="!!shown()['reference']"
                      [attr.aria-describedby]="describedBy('receipt-reference', shown()['reference'])"
                    />
                  </vs-form-field>
                  <vs-form-field label="Ghi chú" for="receipt-note" [error]="shown()['note']" class="sm:col-span-2">
                    <input
                      nz-input
                      id="receipt-note"
                      name="note"
                      autocomplete="off"
                      maxlength="200"
                      [ngModel]="note()"
                      (ngModelChange)="note.set($event)"
                      [attr.aria-invalid]="!!shown()['note']"
                      [attr.aria-describedby]="describedBy('receipt-note', shown()['note'])"
                    />
                  </vs-form-field>
                </div>
              </fieldset>
              <div class="flex flex-wrap justify-end gap-2 border-t border-border bg-surface-subtle px-4 py-3">
                <a nz-button routerLink="/operations/stock" [queryParams]="{ branch: branchCode() }">Hủy</a>
                <button nz-button type="button" [disabled]="saving() === 'leave'" [nzLoading]="saving() === 'stay'" (click)="save('stay')">
                  Ghi nhận và nhập tiếp
                </button>
                <button nz-button nzType="primary" type="submit" [disabled]="saving() === 'stay'" [nzLoading]="saving() === 'leave'">
                  Ghi nhận nhập kho
                </button>
              </div>
            </form>
          </vs-panel>
        }
      </ng-template>
    </vs-query-state>
  `,
})
export class StockReceivePage {
  private readonly router = inject(Router)
  private readonly queryClient = inject(QueryClient)
  private readonly notify = inject(NzMessageService)
  /** A receipt without an answer stays one receipt when it is sent again, also after other lines of the document. */
  private readonly attempts = new IdempotencyKeys()
  private readonly injector = inject(Injector)
  private readonly ingredientField = viewChild<ElementRef<HTMLSelectElement>>('ingredientField')
  protected readonly overrides = { [Code.Unavailable]: UNANSWERED, [Code.DeadlineExceeded]: UNANSWERED }
  /** The `branch` query parameter: the branch to receive at. */
  readonly branch = input<string>()

  protected readonly describedBy = describedBy
  protected readonly base = baseUnitLabel
  protected readonly branches = injectBranches()
  private readonly ingredientList = injectQuery(() => ({ method: InventoryService.method.listIngredients, input: {} }))
  protected readonly receive = injectMutation(InventoryService.method.receiveStock)
  protected readonly loading = combineQueries(this.branches.query, this.ingredientList)
  /** The active branches where the user may receive stock (ADR 0014); the server checks the branch again. */
  protected readonly choice = workingBranch(this.branches.branches, P.stockReceive, this.branch, { activeOnly: true })
  protected readonly activeBranches = computed(() => this.choice().options)
  protected readonly ingredients = computed(() =>
    (this.ingredientList.data()?.ingredients ?? []).filter((i) => i.active).toSorted((a, b) => a.name.localeCompare(b.name, 'vi')),
  )

  private readonly initial = computed(() => this.choice().branch)
  protected readonly branchId = signal('')
  private readonly receivingBranch = computed(() => this.branches.branches().find((b) => b.id === this.branchId()))
  protected readonly branchCode = computed(() => this.receivingBranch()?.code)
  protected readonly ingredientId = signal('')
  protected readonly quantity = signal('')
  /** The chosen `ReceiptUnit`'s key. */
  protected readonly unitKey = signal('')
  protected readonly cost = signal('')
  /** A typed price was cleared because the unit it was for is no longer the one chosen. */
  protected readonly costCleared = signal(false)
  protected readonly now = signal(localInputValue(new Date()))
  /** The time the future-time check compares with, refreshed on each submit (`Date.now()` alone is not a signal). */
  private readonly clock = signal(Date.now())
  protected readonly receivedAt = signal(this.now())
  private readonly receivedInstant = computed(() => readDateTime(this.receivedAt()))
  /** The receiving time in the branch's zone, below the fields that take the device's own. */
  protected readonly timeText = computed(() =>
    this.receivedInstant() ? receiveTimeText(this.receivedAt(), this.receivingBranch()?.timeZone) : undefined,
  )
  protected readonly reference = signal('')
  protected readonly note = signal('')
  /** Without the branch: it is where the user works, chosen in advance as a rule, and is nothing to lose. */
  private readonly held = () => ({
    ingredient: this.ingredientId(),
    unit: this.unitKey(),
    quantity: this.quantity(),
    cost: this.cost(),
    at: this.receivedAt(),
    reference: this.reference(),
    note: this.note(),
  })
  private readonly entry = askBeforeLeavingEntry(this.held)
  /** Where the receipt being sent leads: to the stock, or to the next line here. */
  protected readonly saving = signal<'leave' | 'stay' | undefined>(undefined)
  private readonly submitted = signal(false)
  private readonly focusMistake = injectFocusMistake()

  private readonly ingredient = computed(() => this.ingredients().find((i) => i.id === this.ingredientId()))
  protected readonly units = computed(() => receiptUnits(this.ingredient()))
  protected readonly selectedUnit = computed(() => this.units().find((u) => u.key === this.unitKey()))
  protected readonly unitHint = computed(() => (this.ingredient() ? undefined : 'Chọn nguyên liệu trước.'))
  /** "1,25 kg = 1.250 g", or the conversion of a pack: the entry in the unit stock is kept in. */
  protected readonly summary = computed(() => {
    const ingredient = this.ingredient()
    const unit = this.selectedUnit()
    return ingredient && unit ? receiptSummary(parseQuantity(this.quantity()), unit, ingredient) : undefined
  })
  protected readonly costHint = computed(() => {
    const unit = this.selectedUnit()
    if (!unit) return this.costCleared() ? 'Đã xóa đơn giá cũ. Chọn đơn vị rồi nhập lại.' : 'Chọn đơn vị trước.'
    if (this.costCleared()) return `Đã xóa đơn giá của đơn vị cũ. Nhập giá cho 1 ${unit.label}.`
    return `Giá cho 1 ${unit.label} theo chứng từ nhập. Chỉ ghi vào phiếu nhập, chưa dùng để tính giá vốn.`
  })
  private readonly errors = computed(() => {
    const errors: Record<string, string> = {}
    if (!this.activeBranches().some((b) => b.id === this.branchId())) errors['branch'] = 'Chọn chi nhánh.'
    if (!this.ingredient()) errors['ingredient'] = 'Chọn nguyên liệu.'
    const milli = parseQuantity(this.quantity())
    const unit = this.selectedUnit()
    // The unit waits for the ingredient and the price for the unit: a disabled field reports nothing of its own.
    if (this.ingredient() && !unit) errors['unit'] = 'Chọn đơn vị.'
    if (milli === null) errors['quantity'] = QUANTITY_ERROR
    else if (unit && receiptBaseMilli(milli, unit) === null) errors['quantity'] = 'Số lượng quy về đơn vị cơ bản có quá 3 chữ số thập phân.'
    if (unit && parseUnitCost(this.cost()) === null) errors['cost'] = 'Nhập đơn giá từ 0, ví dụ 250.000 hoặc 12,5.'
    const at = this.receivedInstant()
    if (!at) errors['at'] = 'Nhập ngày và giờ nhận hàng, ví dụ 24/12/2026 và 17:58.'
    else if (at.getTime() > this.clock() + 60_000) errors['at'] = 'Thời điểm nhận hàng không được ở tương lai.'
    const reference = optionalTextError(this.reference(), 60)
    if (reference) errors['reference'] = reference
    const note = optionalTextError(this.note(), 200)
    if (note) errors['note'] = note
    return errors
  })
  protected readonly shown = computed(() => (this.submitted() ? this.errors() : {}))

  constructor() {
    effect(() => {
      const branch = this.initial()
      if (branch && !untracked(this.branchId)) this.branchId.set(branch.id)
    })
  }

  protected setIngredient(id: string): void {
    if (id === this.ingredientId()) return
    this.ingredientId.set(id)
    this.setUnit('')
  }

  /** Chooses the unit. The price typed was per the unit before, so it is cleared rather than read as a price per this one. */
  protected setUnit(key: string): void {
    if (key === this.unitKey()) return
    this.unitKey.set(key)
    if (this.cost().trim() !== '') this.costCleared.set(true)
    this.cost.set('')
  }

  protected async save(then: 'leave' | 'stay'): Promise<void> {
    this.submitted.set(true)
    this.now.set(localInputValue(new Date()))
    this.clock.set(Date.now())
    const unit = this.selectedUnit()
    const at = this.receivedInstant()
    if (this.saving()) return
    if (!unit || !at || Object.keys(this.errors()).length > 0) {
      this.focusMistake()
      return
    }
    const input = {
      branchId: this.branchId(),
      ingredientId: this.ingredientId(),
      quantity: { milli: parseQuantity(this.quantity()) ?? 0n },
      unit: unit.unit,
      packUnitId: unit.pack?.id ?? '',
      unitCost: { microVnd: parseUnitCost(this.cost()) ?? 0n },
      receivedAt: timestampFromDate(at),
      reference: this.reference().trim(),
      note: this.note().trim(),
    }
    const sent = this.held()
    // The branch the receipt is for, even if the picker changes while it is sent.
    const branchCode = this.branchCode()
    const line = `${this.ingredient()?.name ?? ''}, ${formatMilli(input.quantity.milli)} ${unit.label}`
    this.saving.set(then)
    try {
      await this.attempts.run(fingerprintOf(input), (idempotencyKey) => this.receive.mutate({ ...input, idempotencyKey }))
      this.queryClient.invalidate(InventoryService)
      if (then === 'stay') {
        this.notify.success(`Đã ghi nhận nhập kho: ${line}.`)
        this.startNextLine(sent)
        return
      }
      this.entry.saved(sent)
      this.notify.success('Đã ghi nhận nhập kho.')
      await this.router.navigate(['/operations/stock'], { queryParams: { branch: branchCode } })
    } catch {
      // The error alert shows the server's answer.
      this.focusMistake()
    } finally {
      this.saving.set(undefined)
    }
  }

  /**
   * The branch, the time, the reference and the note belong to the document and stay for its next ingredient. They are
   * recorded with the line before, so on their own they are no unsaved change.
   */
  private startNextLine(sent: ReturnType<typeof this.held>): void {
    this.setIngredient('')
    this.quantity.set('')
    this.costCleared.set(false)
    this.submitted.set(false)
    this.entry.saved({ ...sent, ingredient: '', unit: '', quantity: '', cost: '' })
    // Locked until the next rendering.
    afterNextRender({ read: () => this.ingredientField()?.nativeElement.focus() }, { injector: this.injector })
  }
}
