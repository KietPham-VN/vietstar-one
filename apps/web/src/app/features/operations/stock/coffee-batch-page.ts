import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Router, RouterLink } from '@angular/router'
import { IngredientKind, InventoryService } from '@vietstar/api-client/operations/inventory'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzMessageService } from 'ng-zorro-antd/message'
import { fingerprintOf, IdempotencyKeys } from '../../../core/forms/idempotency'
import { askBeforeLeavingEntry } from '../../../core/forms/unsaved-changes'
import { P } from '../../../core/identity/permissions'
import { parseQuantity } from '../../../core/operations/values'
import { workingBranch } from '../../../core/operations/working-branch'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { BackLink } from '../../../shared/ui/back-link'
import { FormFieldFrame } from '../../../shared/ui/form-field'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { combineQueries, QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { BranchChoicePanel, injectBranches } from '../shared/operations-data'

@Component({
  selector: 'vs-coffee-batch-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    BackLink,
    BranchChoicePanel,
    EmptyState,
    ErrorAlert,
    FormFieldFrame,
    FormsModule,
    NzButtonModule,
    NzInputModule,
    PageHeader,
    Panel,
    QueryState,
    RouterLink,
  ],
  template: `
    <vs-back-link to="/operations/stock" label="Tồn kho" />
    <vs-page-header title="Ghi mẻ pha cà phê" />
    <vs-query-state [query]="loading">
      <ng-template>
        <fieldset class="mb-4 min-w-0" [disabled]="saving()">
          <vs-branch-choice controlId="batch-branch" purpose="ghi mẻ pha" [choice]="choice()" (changed)="choose($event)" />
        </fieldset>
        @if (choice().branch) {
          @if (grounds().length === 0 || brewed().length === 0) {
            <vs-empty-state
              title="Chưa đủ nguyên liệu để ghi mẻ"
              description="Cần có cà phê bột theo gam và cà phê pha thuộc nhóm bán thành phẩm theo ml đang hoạt động."
            />
          } @else {
            <vs-panel title="Nguyên liệu và sản lượng thực tế" class="max-w-3xl">
              <form (submit)="$event.preventDefault(); save()">
                <fieldset class="grid min-w-0 gap-4 p-4 sm:grid-cols-2" [disabled]="saving()">
                  @if (record.error()) {
                    <vs-error-alert class="sm:col-span-2" [error]="record.error()" />
                  }
                  <vs-form-field label="Cà phê bột" for="batch-grounds" [required]="true">
                    <select id="batch-grounds" class="vs-native-select w-full" name="grounds" required [(ngModel)]="groundsId">
                      <option value="" disabled>Chọn cà phê bột</option>
                      @for (ingredient of grounds(); track ingredient.id) {
                        <option [value]="ingredient.id">{{ ingredient.name }}</option>
                      }
                    </select>
                  </vs-form-field>
                  <vs-form-field
                    label="Lượng bột đã dùng (g)"
                    for="batch-grounds-amount"
                    [required]="true"
                    [error]="amountError(groundsAmount())"
                  >
                    <input
                      nz-input
                      id="batch-grounds-amount"
                      name="groundsAmount"
                      inputmode="decimal"
                      required
                      [(ngModel)]="groundsAmount"
                      [attr.aria-invalid]="!!amountError(groundsAmount())"
                      [attr.aria-describedby]="amountError(groundsAmount()) ? 'batch-grounds-amount-error' : null"
                    />
                  </vs-form-field>
                  <vs-form-field label="Cà phê pha" for="batch-brewed" [required]="true">
                    <select id="batch-brewed" class="vs-native-select w-full" name="brewed" required [(ngModel)]="brewedId">
                      <option value="" disabled>Chọn cà phê pha</option>
                      @for (ingredient of brewed(); track ingredient.id) {
                        <option [value]="ingredient.id">{{ ingredient.name }}</option>
                      }
                    </select>
                  </vs-form-field>
                  <vs-form-field
                    label="Lượng cà phê thu được (ml)"
                    for="batch-brewed-amount"
                    [required]="true"
                    [error]="amountError(brewedAmount())"
                  >
                    <input
                      nz-input
                      id="batch-brewed-amount"
                      name="brewedAmount"
                      inputmode="decimal"
                      required
                      [(ngModel)]="brewedAmount"
                      [attr.aria-invalid]="!!amountError(brewedAmount())"
                      [attr.aria-describedby]="amountError(brewedAmount()) ? 'batch-brewed-amount-error' : null"
                    />
                  </vs-form-field>
                </fieldset>
                <div class="flex justify-end gap-2 border-t border-border bg-surface-subtle px-4 py-3">
                  <a nz-button routerLink="/operations/stock" [queryParams]="{ branch: choice().branch?.code }">Hủy</a>
                  <button nz-button nzType="primary" type="submit" [nzLoading]="saving()" [disabled]="!entry()">Ghi mẻ pha</button>
                </div>
              </form>
            </vs-panel>
          }
        }
      </ng-template>
    </vs-query-state>
  `,
})
export class CoffeeBatchPage {
  readonly branch = input<string>()
  private readonly router = inject(Router)
  private readonly queries = inject(QueryClient)
  private readonly messages = inject(NzMessageService)
  private readonly attempts = new IdempotencyKeys()
  private readonly branches = injectBranches()
  private readonly ingredients = injectQuery(() => ({ method: InventoryService.method.listIngredients, input: {} }))
  protected readonly loading = combineQueries(this.branches.query, this.ingredients)
  protected readonly choice = workingBranch(this.branches.branches, P.stockReceive, this.branch, { activeOnly: true })
  protected readonly record = injectMutation(InventoryService.method.recordCoffeeBatch)
  protected readonly saving = signal(false)
  protected readonly groundsId = signal('')
  protected readonly brewedId = signal('')
  protected readonly groundsAmount = signal('')
  protected readonly brewedAmount = signal('')
  private readonly active = computed(() => (this.ingredients.data()?.ingredients ?? []).filter((i) => i.active))
  protected readonly grounds = computed(() => this.active().filter((i) => i.kind === IngredientKind.RAW && i.baseUnit === BaseUnit.GRAM))
  protected readonly brewed = computed(() =>
    this.active().filter((i) => i.kind === IngredientKind.SEMI_FINISHED && i.baseUnit === BaseUnit.MILLILITRE),
  )
  private readonly held = () => [this.groundsId(), this.groundsAmount(), this.brewedId(), this.brewedAmount()]
  private readonly leaving = askBeforeLeavingEntry(this.held)

  protected readonly entry = computed(() => {
    const branch = this.choice().branch
    const grounds = parseQuantity(this.groundsAmount())
    const brewed = parseQuantity(this.brewedAmount())
    const groundsId = this.groundsId()
    const brewedCoffeeId = this.brewedId()
    if (
      !branch ||
      grounds === null ||
      brewed === null ||
      this.loading.isOutdated?.() ||
      !this.grounds().some((i) => i.id === groundsId) ||
      !this.brewed().some((i) => i.id === brewedCoffeeId)
    )
      return undefined
    return { branchId: branch.id, groundsId, grounds: { milli: grounds }, brewedCoffeeId, brewedCoffee: { milli: brewed } }
  })

  protected amountError(text: string): string | undefined {
    return text && parseQuantity(text) === null ? 'Nhập số dương với tối đa 3 chữ số thập phân.' : undefined
  }

  protected choose(branch: string): void {
    void this.router.navigate([], { queryParams: { branch } })
  }

  protected async save(): Promise<void> {
    const entry = this.entry()
    if (!entry || this.saving()) return
    this.saving.set(true)
    try {
      await this.attempts.run(fingerprintOf(entry), (idempotencyKey) => this.record.mutate({ ...entry, idempotencyKey }))
    } catch {
      // The mutation exposes the server error and the retry keeps its key if the outcome is unknown.
      return
    } finally {
      this.saving.set(false)
    }
    this.groundsAmount.set('')
    this.brewedAmount.set('')
    this.leaving.saved(this.held())
    this.queries.invalidate(InventoryService)
    this.messages.success('Đã ghi mẻ pha cà phê.')
  }
}
