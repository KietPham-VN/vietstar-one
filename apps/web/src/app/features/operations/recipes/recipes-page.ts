import { ChangeDetectionStrategy, Component, computed, linkedSignal, type ResourceRef, type Signal, signal } from '@angular/core'
import { RouterLink } from '@angular/router'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { injectCursorPages } from '../../../core/query/query'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { DateTime } from '../../../shared/ui/form-field'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { type QueryLike, QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { injectModifierRecipes, injectRecipes, type RecipeMap } from '../shared/operations-data'

/** A row of either table: the subject, whether its recipe has loaded, and its current company version. */
function recipeRow(id: string, recipes: RecipeMap | undefined) {
  const recipe = recipes?.get(id)
  return { id, loaded: recipes?.has(id) ?? false, version: recipe?.version, publishedAt: recipe?.publishedAt }
}

/**
 * The recipes of the rows shown, and one loading and error state for a paged table and them. The recipes of the page
 * before stay until the next page's arrive, so a page change keeps the table (and the footer's focus) on screen.
 */
function pagedRecipes(
  pages: QueryLike,
  recipes: ResourceRef<RecipeMap | undefined>,
): { map: Signal<RecipeMap | undefined>; state: QueryLike } {
  const map = linkedSignal<RecipeMap | undefined, RecipeMap | undefined>({
    source: () => (recipes.hasValue() ? recipes.value() : undefined),
    computation: (next, previous) => next ?? previous?.value,
  })
  const failed = computed(() => recipes.status() === 'error')
  return {
    map,
    state: {
      isPending: computed(() => pages.isPending() || (map() === undefined && !failed())),
      isError: computed(() => pages.isError() || failed()),
      error: computed(() => (pages.isError() ? pages.error() : recipes.error())),
      refetch: () => {
        pages.refetch()
        recipes.reload()
      },
    },
  }
}

/**
 * The sizes of the items on sale and the modifiers of the groups on sale, each a page at a time by name (ListMenuItems,
 * ListModifierGroups), with the current company recipe version of the rows shown (GetRecipe per size,
 * GetRecipeHistory per modifier).
 */
@Component({
  selector: 'vs-recipes-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, NzTableModule, NzTagModule, CursorFooter, DateTime, PageHeader, Panel, QueryState, EmptyState],
  template: `
    <vs-page-header
      title="Công thức"
      description="Định lượng nguyên liệu cho một ly của từng cỡ và cho từng tùy chọn. Khi pha, hệ thống trừ kho theo phiên bản công thức đang áp dụng."
    />
    <div class="space-y-4">
      <vs-panel title="Món">
        <vs-query-state [query]="items.state" [skeleton]="{ columns: 4 }">
          <ng-template>
            <nz-table #table [nzData]="rows()" [nzFrontPagination]="false" [nzShowPagination]="false" [nzNoResult]="noItem" nzSize="middle">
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
                @for (row of table.data; track row.id) {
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
                      @if (!row.loaded) {
                        <span class="text-muted">Đang tải…</span>
                      } @else if (row.version) {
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
            <ng-template #noItem><vs-empty-state title="Thực đơn chưa có món nào đang bán" /></ng-template>
            <vs-cursor-footer
              [pages]="itemPages"
              [rowCount]="rows().length"
              [pageSize]="itemPageSize()"
              (pageSizeChange)="itemPageSize.set($event)"
            />
          </ng-template>
        </vs-query-state>
      </vs-panel>

      <vs-panel
        title="Tùy chọn"
        description="Công thức của công ty theo từng tùy chọn; chi nhánh có thể có công thức riêng. Tùy chọn không có công thức áp dụng tại chi nhánh thì không trừ nguyên liệu khi pha."
      >
        <vs-query-state [query]="modifiers.state" [skeleton]="{ columns: 4 }">
          <ng-template>
            <nz-table
              #modifierTable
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
                @for (row of modifierTable.data; track row.id) {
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
                      @if (!row.loaded) {
                        <span class="text-muted">Đang tải…</span>
                      } @else if (row.version) {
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
            <ng-template #noModifier><vs-empty-state title="Thực đơn chưa có tùy chọn nào đang bán" /></ng-template>
            <vs-cursor-footer
              [pages]="groupPages"
              [rowCount]="modifierRows().length"
              [pageSize]="groupPageSize()"
              (pageSizeChange)="groupPageSize.set($event)"
            />
          </ng-template>
        </vs-query-state>
      </vs-panel>
    </div>
  `,
})
export class RecipesPage {
  protected readonly itemPageSize = signal(25)
  protected readonly groupPageSize = signal(25)
  protected readonly itemPages = injectCursorPages(() => ({
    method: MenuService.method.listMenuItems,
    input: (pageToken) => ({ activeOnly: true, pageSize: this.itemPageSize(), pageToken }),
    nextPageToken: (page) => page.nextPageToken,
  }))
  protected readonly groupPages = injectCursorPages(() => ({
    method: MenuService.method.listModifierGroups,
    input: (pageToken) => ({ activeOnly: true, pageSize: this.groupPageSize(), pageToken }),
    nextPageToken: (page) => page.nextPageToken,
  }))
  private readonly variants = computed(() =>
    (this.itemPages.page()?.items ?? []).flatMap((item) => item.variants.map((variant) => ({ item, variant }))),
  )
  /** The active modifiers of the groups on the page: what the POS offers. */
  private readonly modifierList = computed(() =>
    (this.groupPages.page()?.modifierGroups ?? []).flatMap((group) =>
      group.modifiers.filter((modifier) => modifier.active).map((modifier) => ({ group, modifier })),
    ),
  )
  protected readonly items = pagedRecipes(this.itemPages, injectRecipes(computed(() => this.variants().map(({ variant }) => variant.id))))
  protected readonly modifiers = pagedRecipes(
    this.groupPages,
    injectModifierRecipes(computed(() => this.modifierList().map(({ modifier }) => modifier.id))),
  )
  protected readonly rows = computed(() =>
    this.variants().map(({ item, variant }) => ({ ...recipeRow(variant.id, this.items.map()), item: item.name, size: variant.name })),
  )
  protected readonly modifierRows = computed(() =>
    this.modifierList().map(({ group, modifier }) => ({
      ...recipeRow(modifier.id, this.modifiers.map()),
      name: modifier.name,
      group: group.name,
    })),
  )
}
