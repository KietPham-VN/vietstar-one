import { ChangeDetectionStrategy, Component, computed } from '@angular/core'
import { RouterLink } from '@angular/router'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { injectQuery } from '../../../core/query/query'
import { DateTime } from '../../../shared/ui/form-field'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { combineQueries, injectModifierRecipes, injectRecipes, type RecipeMap, resourceQuery } from '../shared/operations-data'

/** A row of either table: the subject, its link and its current company version. */
function recipeRow(id: string, recipes: RecipeMap | undefined) {
  const recipe = recipes?.get(id)
  return { id, version: recipe?.version, publishedAt: recipe?.publishedAt }
}

/**
 * Every size of the company menu and every modifier with its current company recipe version (GetRecipe per size,
 * GetRecipeHistory per modifier).
 */
@Component({
  selector: 'vs-recipes-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, NzTableModule, NzTagModule, DateTime, PageHeader, Panel, QueryState, EmptyState],
  template: `
    <vs-page-header
      title="Công thức"
      description="Định lượng nguyên liệu cho một ly của từng cỡ và cho từng tùy chọn. Khi pha, hệ thống trừ kho theo phiên bản công thức đang áp dụng."
    />
    <vs-query-state [query]="loading" [skeleton]="{ columns: 4 }">
      <ng-template>
        <div class="space-y-4">
          <vs-panel title="Món">
            <nz-table #items [nzData]="rows()" [nzFrontPagination]="false" [nzShowPagination]="false" [nzNoResult]="noItem" nzSize="middle">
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
                @for (row of items.data; track row.id) {
                  <tr>
                    <td>
                      <a
                        [routerLink]="['/operations/recipes', row.id]"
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
            <ng-template #noItem><vs-empty-state title="Thực đơn chưa có món nào" /></ng-template>
          </vs-panel>

          <vs-panel
            title="Tùy chọn"
            description="Công thức của công ty theo từng tùy chọn; chi nhánh có thể có công thức riêng. Tùy chọn không có công thức áp dụng tại chi nhánh thì không trừ nguyên liệu khi pha."
          >
            <nz-table
              #modifiers
              [nzData]="modifierRows()"
              [nzFrontPagination]="false"
              [nzShowPagination]="false"
              [nzNoResult]="noModifier"
              nzSize="middle"
            >
              <caption class="sr-only">
                Công thức theo tùy chọn
              </caption>
              <thead>
                <tr>
                  <th>Tùy chọn</th>
                  <th>Nhóm</th>
                  <th>Công thức</th>
                  <th>Ban hành lúc</th>
                </tr>
              </thead>
              <tbody>
                @for (row of modifiers.data; track row.id) {
                  <tr>
                    <td>
                      <a
                        [routerLink]="['/operations/recipes/modifiers', row.id]"
                        class="text-label-lg text-foreground hover:text-primary hover:underline"
                        >{{ row.name }}</a
                      >
                    </td>
                    <td>{{ row.group }}</td>
                    <td>
                      @if (row.version) {
                        <nz-tag nzColor="success">Phiên bản {{ row.version }}</nz-tag>
                      } @else {
                        <nz-tag>Chưa có công thức công ty</nz-tag>
                      }
                    </td>
                    <td><vs-date-time [value]="row.publishedAt" /></td>
                  </tr>
                }
              </tbody>
            </nz-table>
            <ng-template #noModifier><vs-empty-state title="Thực đơn chưa có tùy chọn nào" /></ng-template>
          </vs-panel>
        </div>
      </ng-template>
    </vs-query-state>
  `,
})
export class RecipesPage {
  protected readonly menu = injectQuery(() => ({ method: MenuService.method.getMenu, input: {} }))
  private readonly variants = computed(() =>
    (this.menu.data()?.items ?? []).filter((item) => item.active).flatMap((item) => item.variants.map((variant) => ({ item, variant }))),
  )
  /** Active modifiers of active groups: what the POS offers. */
  private readonly modifiers = computed(() =>
    (this.menu.data()?.modifierGroups ?? [])
      .filter((group) => group.active)
      .flatMap((group) => group.modifiers.filter((modifier) => modifier.active).map((modifier) => ({ group, modifier }))),
  )
  private readonly recipes = injectRecipes(computed(() => this.variants().map(({ variant }) => variant.id)))
  private readonly modifierRecipes = injectModifierRecipes(computed(() => this.modifiers().map(({ modifier }) => modifier.id)))
  protected readonly loading = combineQueries(this.menu, resourceQuery(this.recipes), resourceQuery(this.modifierRecipes))
  protected readonly rows = computed(() => {
    const recipes = this.recipes.hasValue() ? this.recipes.value() : undefined
    return this.variants().map(({ item, variant }) => ({ ...recipeRow(variant.id, recipes), item: item.name, size: variant.name }))
  })
  protected readonly modifierRows = computed(() => {
    const recipes = this.modifierRecipes.hasValue() ? this.modifierRecipes.value() : undefined
    return this.modifiers().map(({ group, modifier }) => ({ ...recipeRow(modifier.id, recipes), name: modifier.name, group: group.name }))
  })
}
