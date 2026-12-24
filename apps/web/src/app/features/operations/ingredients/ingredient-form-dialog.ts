import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Code } from '@connectrpc/connect'
import { type Ingredient, IngredientKind, InventoryService } from '@vietstar/api-client/operations/inventory'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzMessageService } from 'ng-zorro-antd/message'
import { fingerprintOf, IdempotencyKey } from '../../../core/forms/idempotency'
import { BASE_UNITS, baseUnitName } from '../../../core/operations/values'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { Dialog } from '../../../shared/ui/dialog'
import { describedBy, FormFieldFrame } from '../../../shared/ui/form-field'
import { textError } from '../shared/validation'

/** The kinds an ingredient may have (BR-POS-028); semi-finished ones are made by production recipes from 06.4. */
export const INGREDIENT_KINDS: readonly { readonly kind: IngredientKind; readonly label: string }[] = [
  { kind: IngredientKind.RAW, label: 'Nguyên liệu thô' },
  { kind: IngredientKind.SEMI_FINISHED, label: 'Bán thành phẩm' },
]

/** `Nguyên liệu thô` or `Bán thành phẩm`; unspecified is raw, as on the server. */
export function ingredientKindLabel(kind: IngredientKind): string {
  return kind === IngredientKind.SEMI_FINISHED ? 'Bán thành phẩm' : 'Nguyên liệu thô'
}

/**
 * Adding an ingredient (CreateIngredient) or editing one (UpdateIngredient, from the version shown): name, kind and
 * base unit. The server refuses a base unit change once stock, a recipe or a pack unit uses the ingredient.
 */
@Component({
  selector: 'vs-ingredient-form-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, NzButtonModule, NzInputModule, Dialog, ErrorAlert, FormFieldFrame],
  template: `
    <vs-dialog
      #dialog
      [open]="open()"
      [title]="editing() ? 'Sửa nguyên liệu' : 'Thêm nguyên liệu'"
      [description]="unitHint"
      [busy]="saving()"
      (closed)="closed.emit()"
    >
      <form id="ingredient-form" novalidate (submit)="$event.preventDefault(); save()">
        <!-- Locked while saving: the request is the form as it was, and success closes the dialog. -->
        <fieldset class="space-y-4" [disabled]="saving()">
          @if (error()) {
            <vs-error-alert [error]="error()" [overrides]="overrides" />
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
          <vs-form-field label="Loại" for="ingredient-kind" [required]="true">
            <select id="ingredient-kind" name="kind" class="vs-native-select w-full" [ngModel]="kind()" (ngModelChange)="kind.set(+$event)">
              @for (k of kinds; track k.kind) {
                <option [value]="k.kind">{{ k.label }}</option>
              }
            </select>
          </vs-form-field>
          <vs-form-field label="Đơn vị cơ bản" for="ingredient-unit" [required]="true" [hint]="unitHintNow()">
            <select
              id="ingredient-unit"
              name="unit"
              class="vs-native-select w-full"
              [disabled]="unitLocked()"
              [ngModel]="baseUnit()"
              (ngModelChange)="baseUnit.set(+$event)"
              [attr.aria-describedby]="unitHintNow() ? 'ingredient-unit-hint' : null"
            >
              @for (u of units; track u) {
                <option [value]="u">{{ unitName(u) }}</option>
              }
            </select>
          </vs-form-field>
        </fieldset>
      </form>
      <ng-container vsDialogActions>
        <button nz-button type="button" (click)="dialog.close()">Hủy</button>
        <button nz-button nzType="primary" type="submit" form="ingredient-form" [nzLoading]="saving()">
          {{ editing() ? 'Lưu thay đổi' : 'Thêm nguyên liệu' }}
        </button>
      </ng-container>
    </vs-dialog>
  `,
})
export class IngredientFormDialog {
  private readonly queryClient = inject(QueryClient)
  private readonly notify = inject(NzMessageService)
  /** One for the page, not per opening: a retry after a lost answer, even from a reopened dialog, keeps its key. */
  private readonly idempotency = new IdempotencyKey()

  readonly open = input.required<boolean>()
  /** The ingredient to edit; none adds one. */
  readonly ingredient = input<Ingredient>()
  readonly closed = output()

  protected readonly describedBy = describedBy
  protected readonly units = BASE_UNITS
  protected readonly unitName = baseUnitName
  protected readonly kinds = INGREDIENT_KINDS
  protected readonly unitHint =
    'Tồn kho và công thức đều quy về đơn vị cơ bản. Chỉ đổi được đơn vị cơ bản khi nguyên liệu chưa có tồn kho, công thức hay đơn vị đóng gói.'
  protected readonly lockedHint = 'Đã khóa: nguyên liệu đã có tồn kho, công thức hoặc đơn vị đóng gói dùng đơn vị này.'
  protected readonly overrides = {
    [Code.AlreadyExists]: 'Đã có nguyên liệu cùng tên.',
    [Code.FailedPrecondition]: 'Không đổi được đơn vị cơ bản: nguyên liệu đã có tồn kho, công thức hoặc đơn vị đóng gói dùng đơn vị này.',
  }
  private readonly create = injectMutation(InventoryService.method.createIngredient)
  private readonly update = injectMutation(InventoryService.method.updateIngredient)
  /** Whether the ingredient being edited is used already (GetIngredientUse): its base unit cannot change then. */
  private readonly use = injectQuery(() => {
    const ingredient = this.ingredient()
    return this.open() && ingredient ? { method: InventoryService.method.getIngredientUse, input: { ingredientId: ingredient.id } } : null
  })
  /** What the check answered; nothing once a later one failed: an old answer does not unlock the unit. */
  private readonly used = computed(() => (this.use.isOutdated() ? undefined : this.use.data()?.used))
  /** Locked while the usage check has not answered (or failed): the server would refuse a change of a used unit. */
  protected readonly unitLocked = computed(() => this.editing() && (this.used() ?? true))
  protected readonly unitHintNow = computed(() => {
    if (!this.unitLocked()) return undefined
    if (this.used()) return this.lockedHint
    return this.use.isError() ? this.uncheckedHint : this.checkingHint
  })
  protected readonly checkingHint = 'Đang kiểm tra nguyên liệu đã được dùng chưa.'
  protected readonly uncheckedHint = 'Chưa kiểm tra được nguyên liệu đã được dùng chưa, nên tạm khóa đơn vị cơ bản.'

  /** The ingredient as it was when the dialog opened. */
  private opened: Ingredient | undefined
  protected readonly editing = computed(() => !!this.ingredient())
  protected readonly name = signal('')
  protected readonly kind = signal(IngredientKind.RAW)
  protected readonly baseUnit = signal<BaseUnit>(BaseUnit.GRAM)
  protected readonly saving = signal(false)
  protected readonly error = signal<unknown>(undefined)
  private readonly submitted = signal(false)
  protected readonly nameError = computed(() => (this.submitted() ? textError(this.name(), 80) : undefined))

  constructor() {
    // Each opening starts from the ingredient as shown then (or an empty form), and edits from that version: a list
    // reloaded meanwhile neither resets the form nor hides a conflict.
    effect(() => {
      if (!this.open()) return
      untracked(() => {
        const ingredient = this.ingredient()
        this.opened = ingredient
        this.name.set(ingredient?.name ?? '')
        // Unspecified is raw, as on the server.
        this.kind.set(ingredient?.kind === IngredientKind.SEMI_FINISHED ? IngredientKind.SEMI_FINISHED : IngredientKind.RAW)
        this.baseUnit.set(ingredient?.baseUnit ?? BaseUnit.GRAM)
        this.submitted.set(false)
        this.error.set(undefined)
      })
    })
    // A check answering "used" after the unit was changed (a reload after a refused save) puts the stored unit back.
    effect(() => {
      if (!this.used()) return
      untracked(() => {
        if (this.opened) this.baseUnit.set(this.opened.baseUnit)
      })
    })
  }

  protected async save(): Promise<void> {
    this.submitted.set(true)
    if (textError(this.name(), 80) || this.saving()) return
    const fields = { name: this.name().trim(), kind: this.kind(), baseUnit: this.baseUnit() }
    const ingredient = this.opened
    this.saving.set(true)
    this.error.set(undefined)
    try {
      if (ingredient) {
        const input = { ...fields, ingredientId: ingredient.id, expectedVersion: ingredient.version }
        await this.idempotency.run(fingerprintOf(input), (idempotencyKey) => this.update.mutate({ ...input, idempotencyKey }))
      } else {
        await this.idempotency.run(fingerprintOf(fields), (idempotencyKey) => this.create.mutate({ ...fields, idempotencyKey }))
      }
      this.queryClient.invalidate(InventoryService)
      this.notify.success(ingredient ? 'Đã lưu nguyên liệu.' : 'Đã thêm nguyên liệu.')
      this.saving.set(false)
      this.closed.emit()
    } catch (failure) {
      // A conflict may be the earlier attempt that did reach the server: show the list as it is.
      this.error.set(failure)
      this.queryClient.invalidate(InventoryService)
      this.saving.set(false)
    }
  }
}
