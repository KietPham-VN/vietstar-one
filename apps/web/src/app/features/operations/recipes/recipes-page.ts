import { ChangeDetectionStrategy, Component, computed, linkedSignal, type ResourceRef, type Signal, signal } from '@angular/core'
import { NgTemplateOutlet } from '@angular/common'
import { RouterLink } from '@angular/router'
import { Code } from '@connectrpc/connect'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { hasCode } from '../../../core/errors'
import { injectCursorPages } from '../../../core/query/cursor-pages'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { DetailLink } from '../../../shared/ui/detail-link'
import { DateTime } from '../../../shared/ui/form-field'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { TableScroll } from '../../../shared/ui/table-scroll'
import { injectModifierRecipes, injectRecipes, type RecipeMap } from '../shared/operations-data'

/** A row of either table: the subject, whether its recipe has loaded, and its current company version. */
function recipeRow(id: string, recipes: PagedRecipes) {
  const map = recipes.map()
  const recipe = map?.get(id)
  return { id, loaded: map?.has(id) ?? false, failed: recipes.failed(), version: recipe?.version, publishedAt: recipe?.publishedAt }
}

/** The recipes of the rows shown, with their own failure and retry, apart from the page of the table. */
interface PagedRecipes {
  /** The recipes loaded last: those of the page before stay until the next page's arrive. */
  readonly map: Signal<RecipeMap | undefined>
  readonly failed: Signal<boolean>
  readonly error: Signal<unknown>
  /** Whether reading again can help: not when the recipes may not be read. */
  readonly retryable: Signal<boolean>
  /** Reads the recipes of the rows shown again, and only them. */
  readonly retry: () => void
}

/**
 * A page change keeps the table (and the footer's focus) on screen while the recipes of its rows load, and a failed
 * lookup is shown above the table, which keeps its page.
 */
function pagedRecipes(recipes: ResourceRef<RecipeMap | undefined>): PagedRecipes {
  return {
    map: linkedSignal<RecipeMap | undefined, RecipeMap | undefined>({
      source: () => (recipes.hasValue() ? recipes.value() : undefined),
      computation: (next, previous) => next ?? previous?.value,
    }),
    failed: computed(() => recipes.status() === 'error'),
    error: computed(() => recipes.error()),
    retryable: computed(() => !hasCode(recipes.error(), Code.PermissionDenied)),
    retry: () => {
      recipes.reload()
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
  imports: [
    NgTemplateOutlet,
    RouterLink,
    NzButtonModule,
    NzTableModule,
    NzTagModule,
    ErrorAlert,
    CursorFooter,
    DateTime,
    DetailLink,
    PageHeader,
    Panel,
    QueryState,
    EmptyState,
    TableScroll,
  ],
  template: `
    <vs-page-header
      title="Công thức"
      description="Định lượng nguyên liệu cho một ly của từng cỡ và cho từng tùy chọn. Khi pha, hệ thống trừ kho theo phiên bản công thức đang áp dụng."
    />
    <div class="space-y-4">
      <vs-panel title="Món">
        <vs-query-state [query]="itemPages" [skeleton]="{ columns: 5 }">
          <ng-template>
            <ng-container *ngTemplateOutlet="recipeError; context: { $implicit: items }" />
            <vs-table-scroll>
              <nz-table
                #table
                class="block min-w-160"
                [nzData]="rows()"
                [nzFrontPagination]="false"
                [nzShowPagination]="false"
                [nzNoResult]="noItem"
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
                    <th><span class="sr-only">Thao tác</span></th>
                  </tr>
                </thead>
                <tbody>
                  @for (row of table.data; track row.id) {
                    <tr>
                      <td>
                        <a [routerLink]="['/operations/recipes', row.id]" class="text-label-lg text-primary hover:underline">{{
                          row.item
                        }}</a>
                      </td>
                      <td>{{ row.size || 'Một cỡ' }}</td>
                      <td>
                        @if (!row.loaded) {
                          <span class="text-muted">{{ row.failed ? 'Chưa tải được' : 'Đang tải…' }}</span>
                        } @else if (row.version) {
                          <nz-tag class="min-w-28 text-center" nzColor="success">Phiên bản {{ row.version }}</nz-tag>
                        } @else {
                          <nz-tag class="min-w-28 text-center" nzColor="warning">Chưa có</nz-tag>
                        }
                      </td>
                      <td><vs-date-time [value]="row.publishedAt" /></td>
                      <td class="text-right">
                        <vs-detail-link [link]="['/operations/recipes', row.id]" [name]="row.item + ' cỡ ' + (row.size || 'Một cỡ')" />
                      </td>
                    </tr>
                  }
                </tbody>
              </nz-table>
            </vs-table-scroll>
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
        <vs-query-state [query]="groupPages" [skeleton]="{ columns: 5 }">
          <ng-template>
            <ng-container *ngTemplateOutlet="recipeError; context: { $implicit: modifiers }" />
            <vs-table-scroll>
              <nz-table
                #modifierTable
                class="block min-w-160"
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
                    <th><span class="sr-only">Thao tác</span></th>
                  </tr>
                </thead>
                <tbody>
                  @for (row of modifierTable.data; track row.id) {
                    <tr>
                      <td>
                        <a [routerLink]="['/operations/recipes/modifiers', row.id]" class="text-label-lg text-primary hover:underline">{{
                          row.name
                        }}</a>
                      </td>
                      <td>{{ row.group }}</td>
                      <td>
                        @if (!row.loaded) {
                          <span class="text-muted">{{ row.failed ? 'Chưa tải được' : 'Đang tải…' }}</span>
                        } @else if (row.version) {
                          <nz-tag class="min-w-28 text-center" nzColor="success">Phiên bản {{ row.version }}</nz-tag>
                        } @else {
                          <nz-tag class="min-w-28 text-center">Chưa có công thức công ty</nz-tag>
                        }
                      </td>
                      <td><vs-date-time [value]="row.publishedAt" /></td>
                      <td class="text-right"><vs-detail-link [link]="['/operations/recipes/modifiers', row.id]" [name]="row.name" /></td>
                    </tr>
                  }
                </tbody>
              </nz-table>
            </vs-table-scroll>
            <ng-template #noModifier><vs-empty-state title="Trang này không có tùy chọn đang bán" /></ng-template>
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
    <ng-template #recipeError let-recipes>
      @if (recipes.failed()) {
        <div class="flex flex-wrap items-start gap-3 border-b border-border px-4 py-3">
          <vs-error-alert class="min-w-64 flex-1" [error]="recipes.error()" />
          @if (recipes.retryable()) {
            <button nz-button nzSize="small" type="button" (click)="recipes.retry()">Thử lại</button>
          }
        </div>
      }
    </ng-template>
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
  protected readonly items = pagedRecipes(injectRecipes(computed(() => this.variants().map(({ variant }) => variant.id))))
  protected readonly modifiers = pagedRecipes(injectModifierRecipes(computed(() => this.modifierList().map(({ modifier }) => modifier.id))))
  protected readonly rows = computed(() =>
    this.variants().map(({ item, variant }) => ({ ...recipeRow(variant.id, this.items), item: item.name, size: variant.name })),
  )
  protected readonly modifierRows = computed(() =>
    this.modifierList().map(({ group, modifier }) => ({
      ...recipeRow(modifier.id, this.modifiers),
      name: modifier.name,
      group: group.name,
    })),
  )
}
