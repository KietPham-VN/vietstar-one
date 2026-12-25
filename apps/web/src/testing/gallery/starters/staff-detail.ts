// Starter: a detail page with a destructive action. Copy it into features/<area>/, then change the service, the facts,
// the words and the links.
import { create } from '@bufbuild/protobuf'
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, untracked } from '@angular/core'
import { RouterLink } from '@angular/router'
import { LucideArchive, LucideArrowLeft } from '@lucide/angular'
import { type Product, ProductStatus } from '@vietstar/api-client/catalog'
import { GetProductResponseSchema, ProductService } from '@vietstar/api-client/catalog/products'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzMessageService } from 'ng-zorro-antd/message'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { categoryLabel, statusLabel } from '../../../app/core/catalog/catalog'
import { formatVnd } from '../../../app/core/operations/values'
import { injectMutation, injectQuery } from '../../../app/core/query/query'
import { ConfirmDialog, ConfirmTarget } from '../../../app/shared/ui/confirm-dialog'
import { DateTime } from '../../../app/shared/ui/form-field'
import { PageHeader, Panel } from '../../../app/shared/ui/page-header'
import { QueryState } from '../../../app/shared/ui/query-state'

@Component({
  selector: 'vs-staff-detail-starter',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    LucideArchive,
    LucideArrowLeft,
    NzButtonModule,
    NzTagModule,
    ConfirmDialog,
    DateTime,
    PageHeader,
    Panel,
    QueryState,
  ],
  template: `
    <a routerLink="/staff-list" class="mb-section inline-flex items-center gap-1.5 text-label-lg text-primary hover:underline">
      <svg lucideArrowLeft class="size-4" aria-hidden="true"></svg>Sản phẩm
    </a>
    <vs-query-state [query]="query">
      <ng-template>
        @if (product(); as current) {
          <vs-page-header [title]="current.name">
            <nz-tag vsMeta [nzColor]="current.status === published ? 'success' : 'default'">{{ statusText(current.status) }}</nz-tag>
            @if (current.status !== archived) {
              <button vsActions nz-button nzDanger type="button" (click)="archiving.open(current)">
                <svg lucideArchive class="size-4" aria-hidden="true"></svg>Lưu trữ
              </button>
            }
          </vs-page-header>
          <vs-panel title="Thông tin sản phẩm" class="max-w-3xl">
            <dl class="m-0 grid gap-fields p-panel sm:grid-cols-2">
              <div>
                <dt class="text-label-md text-muted">Nhóm sản phẩm</dt>
                <dd class="m-0">{{ categoryText(current.category) }}</dd>
              </div>
              <div>
                <dt class="text-label-md text-muted">Giá tham khảo</dt>
                <dd class="m-0 tabular-nums">{{ current.priceVnd === undefined ? 'Liên hệ báo giá' : vnd(current.priceVnd) + ' VND' }}</dd>
              </div>
              <div>
                <dt class="text-label-md text-muted">Mã sản phẩm</dt>
                <dd class="m-0"><code class="font-mono text-mono-sm break-all">{{ current.slug }}</code></dd>
              </div>
              <div>
                <dt class="text-label-md text-muted">Cập nhật lần cuối</dt>
                <dd class="m-0"><vs-date-time [value]="current.updatedAt" /></dd>
              </div>
            </dl>
          </vs-panel>
        }
      </ng-template>
    </vs-query-state>
    <!-- The title asks, the description names the record and what follows, the button repeats the verb. -->
    <vs-confirm-dialog
      [open]="archiving.isOpen()"
      title="Lưu trữ sản phẩm?"
      [description]="'“' + (archiving.target()?.name ?? '') + '” sẽ không còn trên website. Có thể khôi phục sau.'"
      confirmLabel="Lưu trữ"
      [destructive]="true"
      [pending]="archive.isPending()"
      [error]="archive.error()"
      (confirm)="confirmArchive()"
      (closed)="archiving.close(); archive.reset()"
    />
  `,
})
export class StaffDetailStarter {
  /** The record, from the address. */
  readonly id = input.required<string>()
  private readonly notify = inject(NzMessageService)
  protected readonly query = injectQuery(() => ({ method: ProductService.method.getProduct, input: { productId: this.id() } }))
  protected readonly product = computed(() => this.query.data()?.product)
  protected readonly archive = injectMutation(ProductService.method.archiveProduct)
  protected readonly archiving = new ConfirmTarget<Product>()

  protected readonly published = ProductStatus.PUBLISHED
  protected readonly archived = ProductStatus.ARCHIVED
  protected readonly statusText = statusLabel
  protected readonly categoryText = categoryLabel
  protected readonly vnd = formatVnd

  constructor() {
    // Another record in the address (Back, say): a question about the one before it goes.
    effect(() => {
      this.id()
      untracked(this.archiving.close)
    })
  }

  protected async confirmArchive(): Promise<void> {
    const target = this.archiving.target()
    if (!target) return
    try {
      const { product } = await this.archive.mutate({ productId: target.id, expectedVersion: target.version })
      // The answer is the record as it is now: show it without asking again, unless the address names another one by now.
      if (product?.id === this.id()) this.query.set(create(GetProductResponseSchema, { product }))
    } catch {
      // The dialog stays open and shows the server's answer.
      return
    }
    this.archiving.close()
    this.notify.success('Đã lưu trữ sản phẩm.')
  }
}
