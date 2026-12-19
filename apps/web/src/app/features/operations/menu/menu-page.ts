import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core'
import { form, FormField, submit, validate } from '@angular/forms/signals'
import { RouterLink } from '@angular/router'
import { LucidePlus } from '@lucide/angular'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzMessageService } from 'ng-zorro-antd/message'
import { NzTableModule } from 'ng-zorro-antd/table'
import { fingerprintOf, IdempotencyKey } from '../../../core/forms/idempotency'
import { P } from '../../../core/identity/permissions'
import { formatVnd } from '../../../core/operations/values'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { Can } from '../../../shared/ui/can'
import { Dialog } from '../../../shared/ui/dialog'
import { describedBy, FormFieldFrame, shownError } from '../../../shared/ui/form-field'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { invalid, textError } from '../shared/validation'

/** The company menu (GetMenu): categories in order, each with its items, sizes and default prices. */
@Component({
  selector: 'vs-menu-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormField,
    RouterLink,
    LucidePlus,
    NzButtonModule,
    NzInputModule,
    NzTableModule,
    Can,
    Dialog,
    ErrorAlert,
    FormFieldFrame,
    PageHeader,
    QueryState,
    EmptyState,
  ],
  template: `
    <vs-page-header title="Thực đơn" description="Thực đơn chung của chuỗi. Từng chi nhánh chọn món để bán tại trang Chi nhánh.">
      <ng-container vsActions>
        <button *vsCan="P.menuManage" nz-button type="button" (click)="openCategory()">
          <svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm danh mục
        </button>
        <a *vsCan="P.menuManage" nz-button nzType="primary" routerLink="/operations/menu/items/new"
          ><svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm món</a
        >
      </ng-container>
    </vs-page-header>
    <vs-query-state [query]="menu" [skeleton]="{ columns: 3 }">
      <ng-template>
        @if (groups().length === 0) {
          <vs-empty-state title="Chưa có danh mục nào" description="Thêm danh mục (ví dụ Cà phê), rồi thêm món vào danh mục." />
        }
        <div class="space-y-4">
          @for (group of groups(); track group.id) {
            <section class="overflow-hidden rounded-md border border-border bg-surface" [attr.aria-labelledby]="'category-' + group.id">
              <h2 [id]="'category-' + group.id" class="border-b border-border px-4 py-3 text-headline-sm text-foreground">
                {{ group.name }}
              </h2>
              <nz-table
                #table
                [nzData]="group.items"
                [nzFrontPagination]="false"
                [nzShowPagination]="false"
                [nzNoResult]="noItems"
                nzSize="middle"
              >
                <caption class="sr-only">
                  {{ group.name }}
                </caption>
                <thead>
                  <tr>
                    <th>Món</th>
                    <th>Cỡ</th>
                    <th class="text-right">Giá mặc định (VND)</th>
                  </tr>
                </thead>
                <tbody>
                  @for (item of table.data; track item.id) {
                    @for (variant of item.variants; track variant.id; let first = $first) {
                      <tr>
                        <td class="text-label-lg">{{ first ? item.name : '' }}</td>
                        <td>{{ variant.name || 'Một cỡ' }}</td>
                        <td class="text-right tabular-nums">{{ vnd(variant.priceVnd) }}</td>
                      </tr>
                    }
                  }
                </tbody>
              </nz-table>
            </section>
          }
        </div>
        <ng-template #noItems><vs-empty-state title="Danh mục chưa có món" /></ng-template>
      </ng-template>
    </vs-query-state>

    <vs-dialog
      #categoryDialog
      [open]="categoryOpen()"
      title="Thêm danh mục"
      description="Danh mục mới đứng cuối thực đơn."
      [busy]="model().submitting()"
      (closed)="categoryOpen.set(false)"
    >
      <form id="category-form" novalidate (submit)="$event.preventDefault(); saveCategory()" class="space-y-4">
        @if (create.error()) {
          <vs-error-alert [error]="create.error()" />
        }
        <vs-form-field label="Tên danh mục" for="category-name" [required]="true" [error]="nameError()">
          <input
            nz-input
            id="category-name"
            autocomplete="off"
            [formField]="model.name"
            [attr.aria-invalid]="!!nameError()"
            [attr.aria-describedby]="describedBy('category-name', nameError())"
          />
        </vs-form-field>
      </form>
      <ng-container vsDialogActions>
        <button nz-button type="button" (click)="categoryDialog.close()">Hủy</button>
        <button nz-button nzType="primary" type="submit" form="category-form" [nzLoading]="model().submitting()">Thêm danh mục</button>
      </ng-container>
    </vs-dialog>
  `,
})
export class MenuPage {
  private readonly queryClient = inject(QueryClient)
  private readonly notify = inject(NzMessageService)
  /** One for the page, not per opening: a retry after a lost answer, even from a reopened dialog, keeps its key. */
  private readonly idempotency = new IdempotencyKey()
  protected readonly P = P
  protected readonly vnd = formatVnd
  protected readonly describedBy = describedBy
  protected readonly menu = injectQuery(() => ({ method: MenuService.method.getMenu, input: {} }))
  protected readonly create = injectMutation(MenuService.method.createMenuCategory)
  protected readonly categoryOpen = signal(false)

  protected readonly groups = computed(() => {
    const data = this.menu.data()
    const categories = (data?.categories ?? []).toSorted((a, b) => a.position - b.position)
    return categories.map((category) => ({
      id: category.id,
      name: category.name,
      items: (data?.items ?? []).filter((item) => item.categoryId === category.id),
    }))
  })

  private readonly values = signal({ name: '' })
  protected readonly model = form(this.values, (path) => {
    validate(path.name, ({ value }) => invalid(textError(value(), 60)))
  })
  protected readonly nameError = () => shownError(this.model.name())

  protected openCategory(): void {
    this.model().reset({ name: '' })
    this.create.reset()
    this.categoryOpen.set(true)
  }

  protected saveCategory(): void {
    void submit(this.model, async () => {
      const input = { name: this.values().name.trim() }
      try {
        await this.idempotency.run(fingerprintOf(input), (idempotencyKey) => this.create.mutate({ ...input, idempotencyKey }))
      } catch {
        // A conflict may be the earlier attempt that did reach the server: show the menu as it is.
        this.queryClient.invalidate(MenuService)
        return undefined
      }
      this.queryClient.invalidate(MenuService)
      this.notify.success('Đã thêm danh mục.')
      // Closed through its input: the dialog refuses `close()` while the form is still submitting.
      this.categoryOpen.set(false)
      return undefined
    })
  }
}
