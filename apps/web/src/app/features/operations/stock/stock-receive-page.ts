import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Router, RouterLink } from '@angular/router'
import { InventoryService } from '@vietstar/api-client/operations/inventory'
import { EnteredUnit } from '@vietstar/api-client/operations/values'
import { NzAlertModule } from 'ng-zorro-antd/alert'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzMessageService } from 'ng-zorro-antd/message'
import { fingerprintOf, IdempotencyKey } from '../../../core/forms/idempotency'
import {
  baseUnitLabel,
  enteredUnitLabel,
  enteredUnitsFor,
  formatMilli,
  formatQuantity,
  parseQuantity,
  parseUnitCost,
  toBaseMilli,
} from '../../../core/operations/values'
import { P } from '../../../core/identity/permissions'
import { workingBranch } from '../../../core/operations/working-branch'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { describedBy, FormFieldFrame } from '../../../shared/ui/form-field'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { injectBranches } from '../shared/operations-data'
import { optionalTextError, QUANTITY_ERROR } from '../shared/validation'

/** `2026-12-18T09:30` for a `datetime-local` input, in the browser's local time. */
function localInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** Records a delivery into a branch's stock (ReceiveStock), in the unit and at the price on the supplier's document. */
@Component({
  selector: 'vs-stock-receive-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    NzAlertModule,
    NzButtonModule,
    NzInputModule,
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
            <form novalidate (submit)="$event.preventDefault(); save()">
              <div class="space-y-4 p-4">
                @if (receive.error()) {
                  <vs-error-alert [error]="receive.error()" />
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
                  <div class="flex items-start gap-3">
                    <vs-form-field
                      class="flex-1"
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
                    <vs-form-field class="w-28" label="Đơn vị" for="receipt-unit" [required]="true">
                      <select
                        id="receipt-unit"
                        name="unit"
                        class="vs-native-select w-full"
                        [ngModel]="unit()"
                        (ngModelChange)="unit.set(+$event)"
                      >
                        @for (u of units(); track u) {
                          <option [value]="u">{{ entered(u) }}</option>
                        }
                      </select>
                    </vs-form-field>
                  </div>
                  <vs-form-field
                    [label]="'Đơn giá (VND / ' + (entered(unit()) || 'đơn vị') + ')'"
                    for="receipt-cost"
                    [required]="true"
                    [error]="shown()['cost']"
                    [hint]="costHint"
                  >
                    <input
                      nz-input
                      id="receipt-cost"
                      name="cost"
                      inputmode="decimal"
                      autocomplete="off"
                      class="text-right tabular-nums"
                      [ngModel]="cost()"
                      (ngModelChange)="cost.set($event)"
                      [attr.aria-invalid]="!!shown()['cost']"
                      [attr.aria-describedby]="describedBy('receipt-cost', shown()['cost'], costHint)"
                    />
                  </vs-form-field>
                  <vs-form-field label="Thời điểm nhận hàng" for="receipt-at" [required]="true" [error]="shown()['at']">
                    <input
                      nz-input
                      id="receipt-at"
                      name="at"
                      type="datetime-local"
                      [max]="now()"
                      [ngModel]="receivedAt()"
                      (ngModelChange)="receivedAt.set($event)"
                      [attr.aria-invalid]="!!shown()['at']"
                      [attr.aria-describedby]="describedBy('receipt-at', shown()['at'])"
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
                    />
                  </vs-form-field>
                </div>
              </div>
              <div class="flex justify-end gap-2 border-t border-border bg-surface-subtle px-4 py-3">
                <a nz-button routerLink="/operations/stock" [queryParams]="{ branch: branchCode() }">Hủy</a>
                <button nz-button nzType="primary" type="submit" [nzLoading]="saving()">Ghi nhận nhập kho</button>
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
  private readonly idempotency = new IdempotencyKey()
  /** The `branch` query parameter: the branch to receive at. */
  readonly branch = input<string>()

  protected readonly describedBy = describedBy
  protected readonly base = baseUnitLabel
  protected readonly entered = enteredUnitLabel
  protected readonly costHint = 'Theo chứng từ nhập. Chỉ ghi vào phiếu nhập, chưa dùng để tính giá vốn.'
  protected readonly branches = injectBranches()
  private readonly ingredientList = injectQuery(() => ({ method: InventoryService.method.listIngredients, input: {} }))
  protected readonly receive = injectMutation(InventoryService.method.receiveStock)
  protected readonly loading = {
    isPending: computed(() => this.branches.query.isPending() || this.ingredientList.isPending()),
    isError: computed(() => this.branches.query.isError() || this.ingredientList.isError()),
    error: computed(() => this.branches.query.error() ?? this.ingredientList.error()),
    refetch: () => {
      this.branches.query.refetch()
      this.ingredientList.refetch()
    },
  }
  /** The active branches where the user may receive stock (ADR 0014); the server checks the branch again. */
  protected readonly choice = workingBranch(this.branches.branches, P.stockReceive, this.branch, { activeOnly: true })
  protected readonly activeBranches = computed(() => this.choice().options)
  protected readonly ingredients = computed(() =>
    (this.ingredientList.data()?.ingredients ?? []).filter((i) => i.active).toSorted((a, b) => a.name.localeCompare(b.name, 'vi')),
  )

  private readonly initial = computed(() => this.choice().branch)
  protected readonly branchId = signal('')
  protected readonly branchCode = computed(() => this.branches.branches().find((b) => b.id === this.branchId())?.code)
  protected readonly ingredientId = signal('')
  protected readonly quantity = signal('')
  protected readonly unit = signal<EnteredUnit>(EnteredUnit.UNSPECIFIED)
  protected readonly cost = signal('')
  protected readonly now = signal(localInputValue(new Date()))
  /** The time the future-time check compares with, refreshed on each submit (`Date.now()` alone is not a signal). */
  private readonly clock = signal(Date.now())
  protected readonly receivedAt = signal(this.now())
  protected readonly reference = signal('')
  protected readonly note = signal('')
  protected readonly saving = signal(false)
  private readonly submitted = signal(false)

  private readonly ingredient = computed(() => this.ingredients().find((i) => i.id === this.ingredientId()))
  protected readonly units = computed(() => {
    const ingredient = this.ingredient()
    return ingredient ? enteredUnitsFor(ingredient.baseUnit) : []
  })
  /** "1,25 kg = 1.250 g": the entry in the unit stock is kept in. */
  protected readonly summary = computed(() => {
    const ingredient = this.ingredient()
    const milli = parseQuantity(this.quantity())
    if (!ingredient || milli === null || !this.units().includes(this.unit())) return undefined
    return `${formatMilli(milli)} ${enteredUnitLabel(this.unit())} = ${formatQuantity(toBaseMilli(milli, this.unit()), ingredient.baseUnit)}`
  })
  private readonly errors = computed(() => {
    const errors: Record<string, string> = {}
    if (!this.activeBranches().some((b) => b.id === this.branchId())) errors['branch'] = 'Chọn chi nhánh.'
    if (!this.ingredient()) errors['ingredient'] = 'Chọn nguyên liệu.'
    if (parseQuantity(this.quantity()) === null) errors['quantity'] = QUANTITY_ERROR
    if (parseUnitCost(this.cost()) === null) errors['cost'] = 'Nhập đơn giá từ 0, ví dụ 250.000 hoặc 12,5.'
    const at = new Date(this.receivedAt())
    if (Number.isNaN(at.getTime())) errors['at'] = 'Chọn thời điểm nhận hàng.'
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
    this.ingredientId.set(id)
    const units = this.units()
    if (!units.includes(this.unit())) this.unit.set(units[0] ?? EnteredUnit.UNSPECIFIED)
  }

  protected async save(): Promise<void> {
    this.submitted.set(true)
    this.now.set(localInputValue(new Date()))
    this.clock.set(Date.now())
    if (Object.keys(this.errors()).length > 0 || this.saving()) return
    const input = {
      branchId: this.branchId(),
      ingredientId: this.ingredientId(),
      quantity: { milli: parseQuantity(this.quantity()) ?? 0n },
      unit: this.unit(),
      unitCost: { microVnd: parseUnitCost(this.cost()) ?? 0n },
      receivedAt: timestampFromDate(new Date(this.receivedAt())),
      reference: this.reference().trim(),
      note: this.note().trim(),
    }
    // The branch the receipt is for, even if the picker changes while it is sent.
    const branchCode = this.branchCode()
    this.saving.set(true)
    try {
      await this.idempotency.run(fingerprintOf(input), (idempotencyKey) => this.receive.mutate({ ...input, idempotencyKey }))
      this.queryClient.invalidate(InventoryService)
      this.notify.success('Đã ghi nhận nhập kho.')
      await this.router.navigate(['/operations/stock'], { queryParams: { branch: branchCode } })
    } catch {
      // The error alert shows the server's answer.
    } finally {
      this.saving.set(false)
    }
  }
}
