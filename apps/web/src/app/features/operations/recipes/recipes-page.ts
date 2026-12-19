import { ChangeDetectionStrategy, Component, computed } from '@angular/core'
import { RouterLink } from '@angular/router'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { injectQuery } from '../../../core/query/query'
import { DateTime } from '../../../shared/ui/form-field'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { injectRecipes, resourceQuery } from '../shared/operations-data'

/** Every size of the company menu with its current recipe version (GetRecipe per size). */
@Component({
  selector: 'vs-recipes-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, NzTableModule, NzTagModule, DateTime, PageHeader, QueryState, EmptyState],
  template: `
    <vs-page-header
      title="Công thức"
      description="Định lượng nguyên liệu cho một ly của từng cỡ. Khi pha, hệ thống trừ kho theo phiên bản công thức hiện hành."
    />
    <vs-query-state [query]="menu" [skeleton]="{ columns: 4 }">
      <ng-template>
        <vs-query-state [query]="recipeState" [skeleton]="{ columns: 4 }">
          <ng-template>
            <div class="overflow-hidden rounded-md border border-border bg-surface">
              <nz-table
                #table
                [nzData]="rows()"
                [nzFrontPagination]="false"
                [nzShowPagination]="false"
                [nzNoResult]="empty"
                nzSize="middle"
              >
                <caption class="sr-only">
                  Công thức theo cỡ món
                </caption>
                <thead>
                  <tr>
                    <th>Món</th>
                    <th>Cỡ</th>
                    <th>Công thức</th>
                    <th>Ban hành lúc</th>
                  </tr>
                </thead>
                <tbody>
                  @for (row of table.data; track row.variantId) {
                    <tr>
                      <td>
                        <a
                          [routerLink]="['/operations/recipes', row.variantId]"
                          class="text-label-lg text-foreground hover:text-primary hover:underline"
                          >{{ row.item }}</a
                        >
                      </td>
                      <td>{{ row.size || 'Một cỡ' }}</td>
                      <td>
                        @if (row.version) {
                          <nz-tag nzColor="success">Phiên bản {{ row.version }}</nz-tag>
                        } @else {
                          <nz-tag nzColor="warning">Chưa có</nz-tag>
                        }
                      </td>
                      <td><vs-date-time [value]="row.publishedAt" /></td>
                    </tr>
                  }
                </tbody>
              </nz-table>
              <ng-template #empty><vs-empty-state title="Thực đơn chưa có món nào" /></ng-template>
            </div>
          </ng-template>
        </vs-query-state>
      </ng-template>
    </vs-query-state>
  `,
})
export class RecipesPage {
  protected readonly menu = injectQuery(() => ({ method: MenuService.method.getMenu, input: {} }))
  private readonly variants = computed(() =>
    (this.menu.data()?.items ?? []).filter((item) => item.active).flatMap((item) => item.variants.map((variant) => ({ item, variant }))),
  )
  private readonly recipes = injectRecipes(computed(() => this.variants().map(({ variant }) => variant.id)))
  protected readonly recipeState = resourceQuery(this.recipes)
  protected readonly rows = computed(() => {
    const recipes = this.recipes.hasValue() ? this.recipes.value() : undefined
    return this.variants().map(({ item, variant }) => {
      const recipe = recipes?.get(variant.id)
      return { variantId: variant.id, item: item.name, size: variant.name, version: recipe?.version, publishedAt: recipe?.publishedAt }
    })
  })
}
