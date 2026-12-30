import { NgTemplateOutlet } from '@angular/common'
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core'
import { LucidePlus } from '@lucide/angular'
import { type Ingredient, InventoryService, type PackUnit } from '@vietstar/api-client/operations/inventory'
import type { BaseUnit } from '@vietstar/api-client/operations/values'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { P } from '../../../core/identity/permissions'
import { baseUnitLabel, formatQuantity } from '../../../core/operations/values'
import { injectCursorPages } from '../../../core/query/cursor-pages'
import { injectUrlState } from '../../../core/routing/url-state'
import { CurrentUser } from '../../../core/session/current-user'
import { Can } from '../../../shared/ui/can'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { ListStatus } from '../../../shared/ui/list-status'
import { injectNarrowerThan } from '../../../shared/ui/narrow'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { type SortColumn, SortHeader, sortOf } from '../../../shared/ui/sort'
import { EmptyState } from '../../../shared/ui/states'
import { TableScroll } from '../../../shared/ui/table-scroll'
import { IngredientFormDialog, ingredientKindLabel } from './ingredient-form-dialog'
import { IngredientPackUnitsDialog } from './ingredient-pack-units-dialog'
import { IngredientStatusDialog } from './ingredient-status-dialog'

const COLUMNS: readonly SortColumn[] = [
  { key: 'name', label: 'Nguyên liệu' },
  { key: 'kind', label: 'Loại' },
]

/** `Hộp = 50 g`, with `(ngừng dùng)` after an inactive one. */
export function packUnitText(pack: PackUnit, unit: BaseUnit): string {
  return `${pack.name} = ${formatQuantity(pack.factor?.milli, unit)}${pack.active ? '' : ' (ngừng dùng)'}`
}

/**
 * The company's ingredients (ListIngredients, a page at a time, by name or kind) with their kind and pack units; adding and
 * editing one, its pack units, and deactivating or reactivating it for holders of `operations.ingredients.manage`.
 */
@Component({
  selector: 'vs-ingredients-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    LucidePlus,
    NzButtonModule,
    NzTableModule,
    NzTagModule,
    Can,
    CursorFooter,
    ListStatus,
    PageHeader,
    QueryState,
    SortHeader,
    EmptyState,
    IngredientFormDialog,
    IngredientPackUnitsDialog,
    IngredientStatusDialog,
    TableScroll,
  ],
  template: `
    <vs-page-header
      title="Nguyên liệu"
      description="Nguyên liệu dùng trong công thức và nhập kho, với đơn vị cơ bản và các đơn vị đóng gói khi nhập hàng."
    >
      <button vsActions *vsCan="P.ingredientsManage" nz-button nzType="primary" type="button" (click)="openForm(undefined)">
        <svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm nguyên liệu
      </button>
    </vs-page-header>
    <vs-list-status
      class="mb-2"
      [count]="pages.page() ? rows().length + ' nguyên liệu trên trang này' : ''"
      [columns]="columns"
      [sort]="order()"
      fallback="name"
      (sortChange)="url.go({ sort: $event })"
    />
    <vs-query-state [query]="pages" [skeleton]="{ columns: narrow() ? 1 : canManage() ? 6 : 5 }">
      <ng-template>
        <div class="overflow-hidden rounded-md border border-border bg-surface">
          @if (narrow()) {
            <ul class="divide-y divide-border" aria-label="Nguyên liệu">
              @for (ingredient of rows(); track ingredient.id) {
                <li class="space-y-1 p-4">
                  <div class="flex items-start justify-between gap-2">
                    <span class="min-w-0 text-label-lg break-words">{{ ingredient.name }}</span>
                    <nz-tag [nzColor]="ingredient.active ? 'success' : 'default'">{{
                      ingredient.active ? 'Đang dùng' : 'Ngừng dùng'
                    }}</nz-tag>
                  </div>
                  <p class="text-body-sm text-muted">{{ kind(ingredient.kind) }} · {{ unit(ingredient.baseUnit) }}</p>
                  <div class="text-body-sm">
                    <span class="text-muted">Đơn vị đóng gói:</span>
                    <ng-container [ngTemplateOutlet]="packUnits" [ngTemplateOutletContext]="{ $implicit: ingredient }" />
                  </div>
                  @if (canManage()) {
                    <!-- The first word starts at the edge of the text above it. -->
                    <div class="-ml-2 flex flex-wrap items-center">
                      <ng-container [ngTemplateOutlet]="actions" [ngTemplateOutletContext]="{ $implicit: ingredient }" />
                    </div>
                  }
                </li>
              } @empty {
                <li><ng-container [ngTemplateOutlet]="empty" /></li>
              }
            </ul>
          } @else {
            <vs-table-scroll>
              <nz-table
                #table
                [nzData]="rows()"
                [nzFrontPagination]="false"
                [nzShowPagination]="false"
                [nzNoResult]="empty"
                nzSize="middle"
              >
                <caption class="sr-only">
                  Nguyên liệu
                </caption>
                <thead>
                  <tr>
                    <th vsSort="name" fallback="name" [sort]="order()" (sortChange)="url.go({ sort: $event })">Nguyên liệu</th>
                    <th vsSort="kind" fallback="name" [sort]="order()" (sortChange)="url.go({ sort: $event })">Loại</th>
                    <th>Đơn vị cơ bản</th>
                    <th>Đơn vị đóng gói</th>
                    <th>Trạng thái</th>
                    @if (canManage()) {
                      <th><span class="sr-only">Thao tác</span></th>
                    }
                  </tr>
                </thead>
                <tbody>
                  @for (ingredient of table.data; track ingredient.id) {
                    <tr>
                      <td class="text-label-lg">{{ ingredient.name }}</td>
                      <td>{{ kind(ingredient.kind) }}</td>
                      <td>{{ unit(ingredient.baseUnit) }}</td>
                      <td class="text-body-sm">
                        <ng-container [ngTemplateOutlet]="packUnits" [ngTemplateOutletContext]="{ $implicit: ingredient }" />
                      </td>
                      <td>
                        <nz-tag [nzColor]="ingredient.active ? 'success' : 'default'">{{
                          ingredient.active ? 'Đang dùng' : 'Ngừng dùng'
                        }}</nz-tag>
                      </td>
                      @if (canManage()) {
                        <td class="text-right whitespace-nowrap">
                          <ng-container [ngTemplateOutlet]="actions" [ngTemplateOutletContext]="{ $implicit: ingredient }" />
                        </td>
                      }
                    </tr>
                  }
                </tbody>
              </nz-table>
            </vs-table-scroll>
          }
          <ng-template #packUnits let-ingredient>
            @for (pack of ingredient.packUnits; track pack.id) {
              <span class="block tabular-nums" [class.text-muted]="!pack.active">{{ packText(pack, ingredient.baseUnit) }}</span>
            } @empty {
              <span class="text-muted">Không có</span>
            }
          </ng-template>
          <ng-template #actions let-ingredient>
            <button
              nz-button
              nzType="link"
              nzSize="small"
              type="button"
              [attr.aria-label]="'Sửa ' + ingredient.name"
              (click)="openForm(ingredient)"
            >
              Sửa
            </button>
            <button
              nz-button
              nzType="link"
              nzSize="small"
              type="button"
              [attr.aria-label]="'Đơn vị đóng gói của ' + ingredient.name"
              (click)="packing.set(ingredient)"
            >
              Đơn vị đóng gói
            </button>
            <button
              nz-button
              nzType="link"
              nzSize="small"
              type="button"
              [nzDanger]="ingredient.active"
              [attr.aria-label]="(ingredient.active ? 'Ngừng dùng ' : 'Dùng lại ') + ingredient.name"
              (click)="status.set(ingredient)"
            >
              {{ ingredient.active ? 'Ngừng dùng' : 'Dùng lại' }}
            </button>
          </ng-template>
          <ng-template #empty><vs-empty-state title="Chưa có nguyên liệu nào" /></ng-template>
          <vs-cursor-footer [pages]="pages" [rowCount]="rows().length" [pageSize]="pageSize()" (pageSizeChange)="pageSize.set($event)" />
        </div>
      </ng-template>
    </vs-query-state>

    <vs-ingredient-form-dialog [open]="formOpen()" [ingredient]="editing()" (closed)="formOpen.set(false)" />
    <vs-ingredient-pack-units-dialog [ingredient]="packing()" (closed)="packing.set(undefined)" />
    <vs-ingredient-status-dialog [ingredient]="status()" (closed)="status.set(undefined)" />
  `,
})
export class IngredientsPage {
  private readonly currentUser = inject(CurrentUser)
  protected readonly P = P
  protected readonly unit = baseUnitLabel
  protected readonly kind = ingredientKindLabel
  protected readonly packText = packUnitText
  protected readonly canManage = computed(() => this.currentUser.can(P.ingredientsManage))
  /** Ingredients are cards where the table has no room for its actions. */
  protected readonly narrow = injectNarrowerThan('md')
  protected readonly url = injectUrlState()
  protected readonly columns = COLUMNS
  protected readonly order = computed(() => sortOf(COLUMNS, this.url.param('sort'), 'name'))
  protected readonly pageSize = signal(25)
  /** A page at a time, as the server sorts them; a change reloads from the first page. */
  protected readonly pages = injectCursorPages(() => ({
    method: InventoryService.method.listIngredients,
    input: (pageToken) => ({ pageSize: this.pageSize(), pageToken, sort: this.order() }),
    nextPageToken: (page) => page.nextPageToken,
  }))
  protected readonly rows = computed(() => this.pages.page()?.ingredients ?? [])

  protected readonly formOpen = signal(false)
  /** The ingredient the form edits; none adds one. */
  protected readonly editing = signal<Ingredient | undefined>(undefined)
  protected readonly packing = signal<Ingredient | undefined>(undefined)
  protected readonly status = signal<Ingredient | undefined>(undefined)

  protected openForm(ingredient: Ingredient | undefined): void {
    this.editing.set(ingredient)
    this.formOpen.set(true)
  }
}
