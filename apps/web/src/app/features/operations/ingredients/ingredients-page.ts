import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Code } from '@connectrpc/connect'
import { LucidePlus } from '@lucide/angular'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { InventoryService } from '@vietstar/api-client/operations/inventory'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzMessageService } from 'ng-zorro-antd/message'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { fingerprintOf, IdempotencyKey } from '../../../core/forms/idempotency'
import { P } from '../../../core/identity/permissions'
import { BASE_UNITS, baseUnitLabel, baseUnitName } from '../../../core/operations/values'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { Can } from '../../../shared/ui/can'
import { Dialog } from '../../../shared/ui/dialog'
import { describedBy, FormFieldFrame } from '../../../shared/ui/form-field'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { textError } from '../shared/validation'

/** The company's ingredients (ListIngredients) and adding one (CreateIngredient). */
@Component({
  selector: 'vs-ingredients-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    LucidePlus,
    NzButtonModule,
    NzInputModule,
    NzTableModule,
    NzTagModule,
    Can,
    Dialog,
    ErrorAlert,
    FormFieldFrame,
    PageHeader,
    QueryState,
    EmptyState,
  ],
  template: `
    <vs-page-header title="Nguyên liệu" description="Nguyên liệu dùng trong công thức và nhập kho, với đơn vị tính cơ bản.">
      <button vsActions *vsCan="P.ingredientsManage" nz-button nzType="primary" type="button" (click)="openCreate()">
        <svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm nguyên liệu
      </button>
    </vs-page-header>
    <vs-query-state [query]="ingredients" [skeleton]="{ columns: 3 }">
      <ng-template>
        <div class="overflow-hidden rounded-md border border-border bg-surface">
          <nz-table #table [nzData]="rows()" [nzFrontPagination]="false" [nzShowPagination]="false" [nzNoResult]="empty" nzSize="middle">
            <caption class="sr-only">
              Nguyên liệu
            </caption>
            <thead>
              <tr>
                <th>Nguyên liệu</th>
                <th>Đơn vị cơ bản</th>
                <th>Trạng thái</th>
              </tr>
            </thead>
            <tbody>
              @for (ingredient of table.data; track ingredient.id) {
                <tr>
                  <td class="text-label-lg">{{ ingredient.name }}</td>
                  <td>{{ unit(ingredient.baseUnit) }}</td>
                  <td>
                    <nz-tag [nzColor]="ingredient.active ? 'success' : 'default'">{{
                      ingredient.active ? 'Đang dùng' : 'Ngừng dùng'
                    }}</nz-tag>
                  </td>
                </tr>
              }
            </tbody>
          </nz-table>
          <ng-template #empty><vs-empty-state title="Chưa có nguyên liệu nào" /></ng-template>
        </div>
      </ng-template>
    </vs-query-state>

    <vs-dialog
      #createDialog
      [open]="open()"
      title="Thêm nguyên liệu"
      description="Đơn vị cơ bản không đổi được sau khi tạo. Tồn kho và công thức đều quy về đơn vị này."
      [busy]="saving()"
      (closed)="open.set(false)"
    >
      <form id="ingredient-form" novalidate (submit)="$event.preventDefault(); save()" class="space-y-4">
        @if (create.error()) {
          <vs-error-alert [error]="create.error()" [overrides]="overrides" />
        }
        <vs-form-field label="Tên nguyên liệu" for="ingredient-name" [required]="true" [error]="nameError()">
          <input
            nz-input
            id="ingredient-name"
            name="name"
            autocomplete="off"
            maxlength="80"
            [ngModel]="name()"
            (ngModelChange)="name.set($event)"
            [attr.aria-invalid]="!!nameError()"
            [attr.aria-describedby]="describedBy('ingredient-name', nameError())"
          />
        </vs-form-field>
        <vs-form-field label="Đơn vị cơ bản" for="ingredient-unit" [required]="true">
          <select
            id="ingredient-unit"
            name="unit"
            class="vs-native-select w-full"
            [ngModel]="baseUnit()"
            (ngModelChange)="baseUnit.set(+$event)"
          >
            @for (u of units; track u) {
              <option [value]="u">{{ unitName(u) }}</option>
            }
          </select>
        </vs-form-field>
      </form>
      <ng-container vsDialogActions>
        <button nz-button type="button" (click)="createDialog.close()">Hủy</button>
        <button nz-button nzType="primary" type="submit" form="ingredient-form" [nzLoading]="saving()">Thêm nguyên liệu</button>
      </ng-container>
    </vs-dialog>
  `,
})
export class IngredientsPage {
  private readonly queryClient = inject(QueryClient)
  private readonly notify = inject(NzMessageService)
  /** One for the page, not per opening: a retry after a lost answer, even from a reopened dialog, keeps its key. */
  private readonly idempotency = new IdempotencyKey()
  protected readonly P = P
  protected readonly describedBy = describedBy
  protected readonly units = BASE_UNITS
  protected readonly unit = baseUnitLabel
  protected readonly unitName = baseUnitName
  protected readonly overrides = { [Code.AlreadyExists]: 'Đã có nguyên liệu cùng tên.' }
  protected readonly ingredients = injectQuery(() => ({ method: InventoryService.method.listIngredients, input: {} }))
  protected readonly rows = computed(() =>
    (this.ingredients.data()?.ingredients ?? []).toSorted((a, b) => a.name.localeCompare(b.name, 'vi')),
  )
  protected readonly create = injectMutation(InventoryService.method.createIngredient)

  protected readonly open = signal(false)
  protected readonly name = signal('')
  protected readonly baseUnit = signal<BaseUnit>(BaseUnit.GRAM)
  protected readonly saving = signal(false)
  private readonly submitted = signal(false)
  protected readonly nameError = computed(() => (this.submitted() ? textError(this.name(), 80) : undefined))

  protected openCreate(): void {
    this.name.set('')
    this.baseUnit.set(BaseUnit.GRAM)
    this.submitted.set(false)
    this.create.reset()
    this.open.set(true)
  }

  protected async save(): Promise<void> {
    this.submitted.set(true)
    if (textError(this.name(), 80) || this.saving()) return
    const input = { name: this.name().trim(), baseUnit: this.baseUnit() }
    this.saving.set(true)
    try {
      await this.idempotency.run(fingerprintOf(input), (idempotencyKey) => this.create.mutate({ ...input, idempotencyKey }))
      this.queryClient.invalidate(InventoryService)
      this.notify.success('Đã thêm nguyên liệu.')
      this.saving.set(false)
      this.open.set(false)
    } catch {
      // A conflict may be the earlier attempt that did reach the server: show the list as it is.
      this.queryClient.invalidate(InventoryService)
      this.saving.set(false)
    }
  }
}
