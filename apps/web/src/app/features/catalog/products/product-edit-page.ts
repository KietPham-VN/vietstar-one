import { ChangeDetectionStrategy, Component, computed, forwardRef, inject, input } from '@angular/core'
import { Router } from '@angular/router'
import { Code } from '@connectrpc/connect'
import { LucideArchive, LucideExternalLink, LucideEye, LucideEyeOff, LucideRotateCcw } from '@lucide/angular'
import { type Product, ProductStatus } from '@vietstar/api-client/catalog'
import { create } from '@bufbuild/protobuf'
import { GetProductResponseSchema, ProductService } from '@vietstar/api-client/catalog/products'
import { NzAlertModule } from 'ng-zorro-antd/alert'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzMessageService } from 'ng-zorro-antd/message'
import { NzTabsModule } from 'ng-zorro-antd/tabs'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { statusLabel } from '../../../core/catalog/catalog'
import { P } from '../../../core/identity/permissions'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { showRecordName } from '../../../core/routing/record-name'
import { optionalBoolean, optionalEnum } from '../../../core/routing/search-params'
import { CurrentUser } from '../../../core/session/current-user'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { BackLink } from '../../../shared/ui/back-link'
import { ConfirmDialog, ConfirmTarget } from '../../../shared/ui/confirm-dialog'
import { PageHeader } from '../../../shared/ui/page-header'
import { PanelPlaceholder, TabsPlaceholder } from '../../../shared/ui/panel-placeholder'
import { QueryState } from '../../../shared/ui/query-state'
import { ProductDetail } from '../../site'
import { productCapabilities, type Transition } from './product-capabilities'
import { ProductForm } from './product-form'
import { productFields, type ProductFormValues, productValues } from './product-form-values'
import { ProductPhotos } from './product-photos'
import { PRODUCT_TRANSITIONS } from './product-transition-copy'
import { EDITED_PRODUCT, injectStoreProduct, productStatusColor } from './store-product'

export const PRODUCT_EDITOR_TABS = ['details', 'photos', 'preview'] as const

@Component({
  selector: 'vs-product-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    LucideArchive,
    LucideExternalLink,
    LucideEye,
    LucideEyeOff,
    LucideRotateCcw,
    NzAlertModule,
    NzButtonModule,
    NzTabsModule,
    NzTagModule,
    ErrorAlert,
    ConfirmDialog,
    PageHeader,
    ProductDetail,
    ProductForm,
    ProductPhotos,
  ],
  template: `
    <vs-page-header [title]="product().name">
      <ng-container vsMeta>
        <nz-tag [nzColor]="statusColor(product().status)">{{ statusText(product().status) }}</nz-tag>
        <code class="font-mono text-mono-sm text-muted">{{ product().slug }}</code>
      </ng-container>
      <ng-container vsActions>
        @if (live()) {
          <a nz-button [href]="'/products/' + product().slug" target="_blank" rel="noopener"
            ><svg lucideExternalLink class="size-4" aria-hidden="true"></svg>Xem trên website</a
          >
        }
        @for (transition of capabilities().transitions; track transition) {
          <button
            nz-button
            type="button"
            [nzType]="transition === 'publish' ? 'primary' : 'default'"
            [nzDanger]="transition === 'archive'"
            [disabled]="transition === 'publish' && capabilities().publishNeedsPhoto"
            (click)="confirming.open(transition)"
          >
            @switch (transition) {
              @case ('publish') {
                <svg lucideEye class="size-4" aria-hidden="true"></svg>
              }
              @case ('unpublish') {
                <svg lucideEyeOff class="size-4" aria-hidden="true"></svg>
              }
              @case ('archive') {
                <svg lucideArchive class="size-4" aria-hidden="true"></svg>
              }
              @case ('restore') {
                <svg lucideRotateCcw class="size-4" aria-hidden="true"></svg>
              }
            }
            {{ copy[transition].label }}
          </button>
        }
      </ng-container>
    </vs-page-header>
    <div class="mb-4 space-y-2">
      @if (created() && product().images.length === 0) {
        <nz-alert nzType="success" nzShowIcon nzMessage="Đã tạo bản nháp. Hãy thêm ít nhất một ảnh trước khi hiển thị lên website." />
      } @else if (capabilities().publishNeedsPhoto && canPublish()) {
        <nz-alert nzType="warning" nzShowIcon nzMessage="Cần ít nhất một ảnh trước khi hiển thị lên website." />
      }
      @if (capabilities().archived) {
        <nz-alert nzType="info" nzShowIcon nzMessage="Sản phẩm đã lưu trữ chỉ có thể xem. Khôi phục để chỉnh sửa." />
      }
      @if (!capabilities().archived && !capabilities().mayChangeLive) {
        <nz-alert
          nzType="info"
          nzShowIcon
          nzMessage="Sản phẩm đang hiển thị trên website. Thay đổi sẽ xuất hiện ngay, nên cần thêm quyền hiển thị sản phẩm."
        />
      }
    </div>
    <nz-tabs [nzSelectedIndex]="tabIndex()" (nzSelectedIndexChange)="selectTab($event)">
      <!-- Rendered eagerly and kept, so unsaved edits survive switching tabs. -->
      <nz-tab nzTitle="Thông tin">
        <div class="max-w-4xl pt-4">
          <vs-product-form
            [initial]="initial()"
            [version]="product().version"
            [disabled]="!capabilities().editable"
            submitLabel="Lưu"
            submittingLabel="Đang lưu…"
            [save]="save"
          >
            @if (update.error()) {
              <vs-error-alert vsError [error]="update.error()" [overrides]="overrides" />
            }
          </vs-product-form>
        </div>
      </nz-tab>
      <nz-tab [nzTitle]="'Ảnh (' + product().images.length + ')'">
        <ng-template nz-tab>
          <div class="max-w-4xl pt-4"><vs-product-photos [product]="product()" [editable]="capabilities().photosEditable" /></div>
        </ng-template>
      </nz-tab>
      <nz-tab nzTitle="Xem trước">
        <ng-template nz-tab>
          <div class="pt-4">
            <nz-alert
              class="mb-4 block"
              nzType="info"
              nzShowIcon
              nzMessage="Bản xem trước dùng dữ liệu hiện tại, kể cả khi sản phẩm chưa hiển thị."
            />
            <div class="rounded-md border border-border bg-background p-4 sm:p-6">
              <vs-product-detail [product]="product()" [headingLevel]="2" />
            </div>
          </div>
        </ng-template>
      </nz-tab>
    </nz-tabs>
    @if (confirming.target(); as transition) {
      <vs-confirm-dialog
        [open]="true"
        [title]="copy[transition].title"
        [description]="copy[transition].description(product().name)"
        [confirmLabel]="copy[transition].label"
        [destructive]="transition === 'archive'"
        [pending]="transitions[transition].isPending()"
        [error]="transitions[transition].error()"
        (confirm)="applyTransition(transition)"
        (closed)="confirming.close(); transitions[transition].reset()"
      />
    }
  `,
})
export class ProductEditor {
  readonly product = input.required<Product>()
  readonly created = input(false)
  readonly tab = input<(typeof PRODUCT_EDITOR_TABS)[number]>('details')
  private readonly router = inject(Router)
  private readonly current = inject(CurrentUser)
  private readonly notify = inject(NzMessageService)
  private readonly store = injectStoreProduct()
  protected readonly copy = PRODUCT_TRANSITIONS
  protected readonly statusText = statusLabel
  protected readonly statusColor = productStatusColor
  protected readonly overrides = { [Code.AlreadyExists]: 'Slug này đã được dùng cho một sản phẩm khác.' }
  protected readonly update = injectMutation(ProductService.method.updateProduct)
  protected readonly transitions = {
    publish: injectMutation(ProductService.method.publishProduct),
    unpublish: injectMutation(ProductService.method.unpublishProduct),
    archive: injectMutation(ProductService.method.archiveProduct),
    restore: injectMutation(ProductService.method.restoreProduct),
  }
  protected readonly confirming = new ConfirmTarget<Transition>()
  protected readonly capabilities = computed(() => productCapabilities(this.product(), (code) => this.current.can(code)))
  protected readonly canPublish = computed(() => this.current.can(P.productsPublish))
  protected readonly live = computed(() => this.product().status === ProductStatus.PUBLISHED)
  protected readonly initial = computed(() => productValues(this.product()))
  protected readonly tabIndex = computed(() => PRODUCT_EDITOR_TABS.indexOf(this.tab()))

  protected selectTab(index: number): void {
    if (index === this.tabIndex()) return
    const tab = PRODUCT_EDITOR_TABS[index]
    void this.router.navigate(['/admin/products', this.product().id], {
      queryParams: { tab: tab === 'details' ? null : tab },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    })
  }

  protected readonly save = async (values: ProductFormValues, expectedVersion: bigint): Promise<void> => {
    try {
      const response = await this.update.mutate({ productId: this.product().id, expectedVersion, fields: productFields(values) })
      this.store(response.product)
      this.notify.success('Đã lưu thay đổi.')
    } catch {
      // Shown by the error alert (Aborted offers a reload).
    }
  }

  protected async applyTransition(transition: Transition): Promise<void> {
    const product = this.product()
    try {
      const response = await this.transitions[transition].mutate({ productId: product.id, expectedVersion: product.version })
      this.store(response.product)
      this.notify.success('Đã cập nhật trạng thái sản phẩm.')
      this.confirming.close()
    } catch {
      // Shown in the dialog.
    }
  }
}

@Component({
  selector: 'vs-product-edit-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BackLink, PageHeader, PanelPlaceholder, QueryState, TabsPlaceholder, ProductEditor],
  providers: [{ provide: EDITED_PRODUCT, useExisting: forwardRef(() => ProductEditPage) }],
  template: `
    <vs-back-link to="/admin/products" label="Sản phẩm" />
    <!-- The editor brings the product's own header, with its actions. -->
    @if (!query.data()) {
      <vs-page-header title="Chi tiết sản phẩm" />
    }
    <vs-query-state [query]="query" [loading]="shape" loadingLabel="Đang tải sản phẩm…">
      <ng-template>
        @if (query.data()?.product; as product) {
          <vs-product-editor [product]="product" [created]="isCreated()" [tab]="activeTab()" />
        }
      </ng-template>
    </vs-query-state>
    <ng-template #shape>
      <vs-tabs-placeholder><vs-panel-placeholder class="max-w-4xl" [fields]="8" layout="sm:grid-cols-2" /></vs-tabs-placeholder>
    </ng-template>
  `,
})
export class ProductEditPage {
  readonly productId = input.required<string>()
  readonly created = input<string>()
  readonly tab = input<string>()
  protected readonly isCreated = computed(() => optionalBoolean(this.created()) === true)
  protected readonly activeTab = computed(() => optionalEnum(PRODUCT_EDITOR_TABS, this.tab()) ?? 'details')
  protected readonly query = injectQuery(() => ({ method: ProductService.method.getProduct, input: { productId: this.productId() } }))

  constructor() {
    showRecordName(() => this.query.data()?.product?.name)
  }

  /** A mutation's response: the next change carries its version at once. */
  set(product: Product): void {
    this.query.set(create(GetProductResponseSchema, { product }))
  }
}
