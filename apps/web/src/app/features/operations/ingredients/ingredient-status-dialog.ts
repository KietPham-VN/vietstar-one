import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core'
import { Code } from '@connectrpc/connect'
import { type Ingredient, InventoryService } from '@vietstar/api-client/operations/inventory'
import { NzMessageService } from 'ng-zorro-antd/message'
import { connectCode } from '../../../core/errors'
import { fingerprintOf, IdempotencyKey } from '../../../core/forms/idempotency'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { ConfirmDialog } from '../../../shared/ui/confirm-dialog'

/**
 * Deactivating or reactivating an ingredient (SetIngredientActive), confirmed first. Deactivation is refused while a
 * current recipe uses the ingredient: the confirmation names those recipes (GetIngredientUse), and a refusal names
 * them again as they are then.
 */
@Component({
  selector: 'vs-ingredient-status-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConfirmDialog],
  template: `
    <vs-confirm-dialog
      [open]="!!ingredient()"
      [title]="(deactivating() ? 'Ngừng dùng ' : 'Dùng lại ') + (ingredient()?.name ?? '') + '?'"
      [description]="
        deactivating()
          ? 'Nguyên liệu ngừng dùng không chọn được khi nhập kho hay viết công thức. Tồn kho và lịch sử vẫn được giữ.'
          : 'Nguyên liệu dùng lại được chọn khi nhập kho và viết công thức.'
      "
      [confirmLabel]="deactivating() ? 'Ngừng dùng' : 'Dùng lại'"
      [destructive]="deactivating()"
      [pending]="change.isPending()"
      [error]="refused() && recipes().length > 0 ? undefined : change.error()"
      (confirm)="confirm()"
      (closed)="close()"
    >
      @if (recipes().length > 0) {
        <div
          [attr.role]="refused() ? 'alert' : null"
          class="rounded-md border border-border px-3 py-2 text-body-md"
          [class]="refused() ? 'bg-error-container text-on-error-container' : 'bg-warning-container text-on-warning-container'"
        >
          <p>
            {{ refused() ? 'Không ngừng dùng được.' : '' }} Công thức hiện hành đang dùng nguyên liệu này. Ban hành phiên bản không dùng nó
            trước khi ngừng dùng:
          </p>
          <ul class="mt-1 list-disc pl-5" aria-label="Công thức đang dùng nguyên liệu">
            @for (recipe of recipes(); track recipe) {
              <li>{{ recipe }}</li>
            }
          </ul>
        </div>
      }
    </vs-confirm-dialog>
  `,
})
export class IngredientStatusDialog {
  private readonly queryClient = inject(QueryClient)
  private readonly notify = inject(NzMessageService)
  private readonly idempotency = new IdempotencyKey()

  /** The ingredient to deactivate (when active) or reactivate; none closes the dialog. */
  readonly ingredient = input<Ingredient>()
  readonly closed = output()

  protected readonly change = injectMutation(InventoryService.method.setIngredientActive)
  protected readonly deactivating = computed(() => this.ingredient()?.active ?? false)
  /** Where an ingredient about to be deactivated is used; only its current recipes matter here. */
  private readonly use = injectQuery(() => {
    const ingredient = this.ingredient()
    return ingredient?.active ? { method: InventoryService.method.getIngredientUse, input: { ingredientId: ingredient.id } } : null
  })
  protected readonly recipes = computed(() =>
    this.deactivating() && !this.use.isOutdated() ? (this.use.data()?.currentRecipes ?? []) : [],
  )
  protected readonly refused = computed(() => connectCode(this.change.error()) === Code.FailedPrecondition)

  protected async confirm(): Promise<void> {
    const ingredient = this.ingredient()
    if (!ingredient || this.change.isPending()) return
    const input = { ingredientId: ingredient.id, active: !ingredient.active, expectedVersion: ingredient.version }
    try {
      await this.idempotency.run(fingerprintOf(input), (idempotencyKey) => this.change.mutate({ ...input, idempotencyKey }))
      this.queryClient.invalidate(InventoryService)
      this.notify.success(input.active ? 'Đã dùng lại nguyên liệu.' : 'Đã ngừng dùng nguyên liệu.')
      this.close()
    } catch {
      // A refusal names the recipes as they are now.
      if (this.refused()) this.use.refetch()
    }
  }

  protected close(): void {
    this.change.reset()
    this.closed.emit()
  }
}
