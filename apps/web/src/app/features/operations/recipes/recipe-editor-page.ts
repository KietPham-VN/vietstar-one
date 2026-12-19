import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { RouterLink } from '@angular/router'
import { Code } from '@connectrpc/connect'
import { LucidePlus, LucideX } from '@lucide/angular'
import { InventoryService } from '@vietstar/api-client/operations/inventory'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { RecipeService } from '@vietstar/api-client/operations/recipes'
import { EnteredUnit } from '@vietstar/api-client/operations/values'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzMessageService } from 'ng-zorro-antd/message'
import { NzTableModule } from 'ng-zorro-antd/table'
import { fingerprintOf, IdempotencyKey } from '../../../core/forms/idempotency'
import { P } from '../../../core/identity/permissions'
import { enteredUnitLabel, enteredUnitsFor, formatQuantity } from '../../../core/operations/values'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { CurrentUser } from '../../../core/session/current-user'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { DateTime, describedBy, FormFieldFrame } from '../../../shared/ui/form-field'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { injectRecipes, resourceQuery } from '../shared/operations-data'
import { checkDraft, type DraftLine, draftFrom, unitFor } from './recipe-draft'

/**
 * One size's recipe: the current version, read-only, and publishing the next one (PublishRecipe). A version never
 * changes; preparation from then on deducts the new one, and earlier consumption keeps the version it used.
 */
@Component({
  selector: 'vs-recipe-editor-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    LucidePlus,
    LucideX,
    NzButtonModule,
    NzInputModule,
    NzTableModule,
    ErrorAlert,
    DateTime,
    FormFieldFrame,
    PageHeader,
    Panel,
    QueryState,
    EmptyState,
  ],
  template: `
    <vs-query-state [query]="loading">
      <ng-template>
        @if (target(); as t) {
          <vs-page-header [title]="'Công thức: ' + t.title" description="Định lượng cho một ly, theo đơn vị cơ bản của nguyên liệu." />
          <div class="space-y-4">
            <vs-panel [title]="current() ? 'Phiên bản hiện hành ' + current()?.version : 'Chưa có công thức'">
              @if (current(); as recipe) {
                <p class="px-4 pt-3 text-body-sm text-muted">Ban hành lúc <vs-date-time [value]="recipe.publishedAt" /></p>
                <nz-table #lines [nzData]="recipe.lines" [nzFrontPagination]="false" [nzShowPagination]="false" nzSize="middle">
                  <caption class="sr-only">
                    Phiên bản hiện hành
                  </caption>
                  <thead>
                    <tr>
                      <th>Nguyên liệu</th>
                      <th class="text-right">Định lượng</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (line of lines.data; track line.ingredientId) {
                      <tr>
                        <td>{{ line.ingredientName }}</td>
                        <td class="text-right tabular-nums">{{ quantity(line.quantity?.milli, line.baseUnit) }}</td>
                      </tr>
                    }
                  </tbody>
                </nz-table>
              } @else {
                <p class="p-4 text-body-md text-muted">Cỡ món này chưa bán được tại chi nhánh cho đến khi có công thức.</p>
              }
            </vs-panel>

            @if (canPublish()) {
              <vs-panel
                title="Ban hành phiên bản mới"
                description="Áp dụng từ lần pha tiếp theo. Nhập số thập phân bằng dấu phẩy, ví dụ 0,018 kg."
              >
                <!-- The ingredient list loads (and fails) here, so the current version above stays readable. -->
                <vs-query-state [query]="ingredientList">
                  <ng-template>
                    <form novalidate (submit)="$event.preventDefault(); publish()">
                      <!-- Locked while publishing, so an edit cannot be lost when the published version reloads the draft. -->
                      <fieldset class="space-y-3 p-4" [disabled]="saving()">
                        @if (publishing.error()) {
                          <vs-error-alert [error]="publishing.error()" [overrides]="overrides" />
                        }
                        @if (shown()['lines']; as linesError) {
                          <p role="alert" class="text-body-sm text-error">{{ linesError }}</p>
                        }
                        @if (ingredients().length === 0) {
                          <vs-empty-state title="Chưa có nguyên liệu nào" description="Thêm nguyên liệu tại trang Nguyên liệu trước." />
                        }
                        @for (line of draft(); track line.key; let i = $index) {
                          <div class="flex flex-wrap items-start gap-3">
                            <vs-form-field
                              class="min-w-56 flex-1"
                              [label]="'Nguyên liệu ' + (i + 1)"
                              [for]="'line-ingredient-' + i"
                              [error]="shown()['ingredient-' + i]"
                            >
                              <select
                                class="vs-native-select w-full"
                                [id]="'line-ingredient-' + i"
                                [name]="'line-ingredient-' + i"
                                [ngModel]="line.ingredientId"
                                (ngModelChange)="setIngredient(i, $event)"
                                [attr.aria-invalid]="!!shown()['ingredient-' + i]"
                                [attr.aria-describedby]="describedBy('line-ingredient-' + i, shown()['ingredient-' + i])"
                              >
                                <option value="">Chọn nguyên liệu</option>
                                @for (ingredient of ingredients(); track ingredient.id) {
                                  <option [value]="ingredient.id">{{ ingredient.name }}</option>
                                }
                              </select>
                            </vs-form-field>
                            <vs-form-field
                              class="w-40"
                              [label]="'Định lượng ' + (i + 1)"
                              [for]="'line-quantity-' + i"
                              [error]="shown()['quantity-' + i]"
                            >
                              <input
                                nz-input
                                class="text-right tabular-nums"
                                inputmode="decimal"
                                autocomplete="off"
                                [id]="'line-quantity-' + i"
                                [name]="'line-quantity-' + i"
                                [ngModel]="line.quantity"
                                (ngModelChange)="update(i, { quantity: $event })"
                                [attr.aria-invalid]="!!shown()['quantity-' + i]"
                                [attr.aria-describedby]="describedBy('line-quantity-' + i, shown()['quantity-' + i])"
                              />
                            </vs-form-field>
                            <vs-form-field class="w-28" [label]="'Đơn vị ' + (i + 1)" [for]="'line-unit-' + i">
                              <select
                                class="vs-native-select w-full"
                                [id]="'line-unit-' + i"
                                [name]="'line-unit-' + i"
                                [ngModel]="line.unit"
                                (ngModelChange)="update(i, { unit: +$event })"
                              >
                                @for (unit of unitsOf(line.ingredientId); track unit) {
                                  <option [value]="unit">{{ unitLabel(unit) }}</option>
                                }
                              </select>
                            </vs-form-field>
                            @if (draft().length > 1) {
                              <button
                                nz-button
                                nzType="text"
                                type="button"
                                class="mt-6"
                                [attr.aria-label]="'Bỏ dòng ' + (i + 1)"
                                (click)="remove(i)"
                              >
                                <svg lucideX class="size-4" aria-hidden="true"></svg>
                              </button>
                            }
                          </div>
                        }
                        <button nz-button type="button" (click)="add()">
                          <svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm nguyên liệu
                        </button>
                      </fieldset>
                      <div class="flex justify-end gap-2 border-t border-border bg-surface-subtle px-4 py-3">
                        <a nz-button routerLink="/operations/recipes">Quay lại</a>
                        <button nz-button nzType="primary" type="submit" [nzLoading]="saving()">
                          Ban hành phiên bản {{ (current()?.version ?? 0) + 1 }}
                        </button>
                      </div>
                    </form>
                  </ng-template>
                </vs-query-state>
              </vs-panel>
            }
          </div>
        } @else {
          <vs-empty-state title="Không tìm thấy cỡ món" description="Cỡ món này không có trong thực đơn." />
        }
      </ng-template>
    </vs-query-state>
  `,
})
export class RecipeEditorPage {
  private readonly queryClient = inject(QueryClient)
  private readonly currentUser = inject(CurrentUser)
  private readonly notify = inject(NzMessageService)
  private readonly idempotency = new IdempotencyKey()
  private nextKey = 0
  readonly variantId = input.required<string>()

  protected readonly describedBy = describedBy
  protected readonly quantity = formatQuantity
  protected readonly unitLabel = enteredUnitLabel
  protected readonly overrides = {
    [Code.InvalidArgument]: 'Nguyên liệu không còn dùng hoặc định lượng không hợp lệ. Vui lòng kiểm tra lại.',
  }
  protected readonly canPublish = computed(() => this.currentUser.can(P.recipesManage) && this.currentUser.can(P.ingredientsRead))
  private readonly menu = injectQuery(() => ({ method: MenuService.method.getMenu, input: {} }))
  // Only the publishing form needs the ingredient list; the current version carries its own names.
  protected readonly ingredientList = injectQuery(() =>
    this.canPublish() ? { method: InventoryService.method.listIngredients, input: {} } : null,
  )
  private readonly recipes = injectRecipes(computed(() => [this.variantId()]))
  protected readonly publishing = injectMutation(RecipeService.method.publishRecipe)

  private readonly recipeState = resourceQuery(this.recipes)
  protected readonly loading = {
    isPending: computed(() => this.menu.isPending() || this.recipeState.isPending()),
    isError: computed(() => this.menu.isError() || this.recipeState.isError()),
    error: computed(() => this.menu.error() ?? this.recipeState.error()),
    refetch: () => {
      this.menu.refetch()
      this.recipeState.refetch()
    },
  }

  protected readonly target = computed(() => {
    for (const item of this.menu.data()?.items ?? []) {
      const variant = item.variants.find((v) => v.id === this.variantId())
      if (variant) return { title: variant.name ? `${item.name} · ${variant.name}` : item.name }
    }
    return undefined
  })
  protected readonly current = computed(() => (this.recipes.hasValue() ? this.recipes.value().get(this.variantId()) : undefined))
  protected readonly ingredients = computed(() =>
    (this.ingredientList.data()?.ingredients ?? []).filter((i) => i.active).toSorted((a, b) => a.name.localeCompare(b.name, 'vi')),
  )
  private readonly byId = computed(() => new Map(this.ingredients().map((ingredient) => [ingredient.id, ingredient])))

  protected readonly draft = signal<DraftLine[]>([])
  protected readonly saving = signal(false)
  private readonly submitted = signal(false)
  private readonly checked = computed(() => checkDraft(this.draft(), this.byId()))
  protected readonly shown = computed(() => (this.submitted() ? this.checked().errors : {}))

  constructor() {
    // Start the draft from the current version once it is known (and again after publishing one).
    effect(() => {
      const recipe = this.current()
      if (!this.recipes.hasValue()) return
      untracked(() => {
        this.draft.set(draftFrom(recipe, () => this.nextKey++))
        this.submitted.set(false)
      })
    })
  }

  protected unitsOf(ingredientId: string): EnteredUnit[] {
    const ingredient = this.byId().get(ingredientId)
    return ingredient ? enteredUnitsFor(ingredient.baseUnit) : []
  }

  protected setIngredient(index: number, ingredientId: string): void {
    this.draft.update((lines) =>
      lines.map((line, i) => (i === index ? { ...line, ingredientId, unit: unitFor(this.byId().get(ingredientId), line.unit) } : line)),
    )
  }

  protected update(index: number, change: Partial<DraftLine>): void {
    this.draft.update((lines) => lines.map((line, i) => (i === index ? { ...line, ...change } : line)))
  }

  protected add(): void {
    this.draft.update((lines) => [...lines, { key: this.nextKey++, ingredientId: '', quantity: '', unit: EnteredUnit.UNSPECIFIED }])
  }

  protected remove(index: number): void {
    this.draft.update((lines) => lines.filter((_, i) => i !== index))
  }

  protected async publish(): Promise<void> {
    this.submitted.set(true)
    const { errors, lines } = this.checked()
    if (Object.keys(errors).length > 0 || this.saving()) return
    const input = { variantId: this.variantId(), lines }
    this.saving.set(true)
    try {
      const response = await this.idempotency.run(fingerprintOf(input), (idempotencyKey) =>
        this.publishing.mutate({ ...input, idempotencyKey }),
      )
      this.queryClient.invalidate(RecipeService, MenuService)
      this.notify.success(`Đã ban hành phiên bản ${response.recipe?.version ?? ''}.`)
    } catch {
      // The error alert shows the server's answer.
    } finally {
      this.saving.set(false)
    }
  }
}
