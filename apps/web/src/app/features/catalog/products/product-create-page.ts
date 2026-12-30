import { ChangeDetectionStrategy, Component, inject } from '@angular/core'
import { Router, RouterLink } from '@angular/router'
import type { Product } from '@vietstar/api-client/catalog'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { fingerprintOf, IdempotencyKey } from '../../../core/forms/idempotency'
import { injectMutation } from '../../../core/query/query'
import { injectListAddress } from '../../../core/routing/list-address'
import { BackLink } from '../../../shared/ui/back-link'
import { PageHeader } from '../../../shared/ui/page-header'
import { ProductForm } from './product-form'
import { productFields, type ProductFormValues } from './product-form-values'
import { injectStoreProduct } from './store-product'

@Component({
  selector: 'vs-product-create-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, NzButtonModule, BackLink, PageHeader, ProductForm],
  host: { class: 'block max-w-4xl' },
  template: `
    <vs-back-link to="/admin/products" label="Sản phẩm" />
    <vs-page-header
      title="Thêm sản phẩm"
      description="Sản phẩm mới được lưu ở dạng bản nháp. Thêm ảnh rồi hiển thị lên website khi sẵn sàng."
    />
    <vs-product-form
      [autoSlug]="true"
      submitLabel="Tạo bản nháp"
      submittingLabel="Đang tạo…"
      [command]="create"
      [save]="save"
      [leave]="open"
    >
      <a vsFooter nz-button [routerLink]="list()">Hủy</a>
    </vs-product-form>
  `,
})
export class ProductCreatePage {
  private readonly router = inject(Router)
  protected readonly list = injectListAddress(() => '/admin/products')
  private readonly store = injectStoreProduct()
  private readonly idempotency = new IdempotencyKey()
  protected readonly create = injectMutation(ProductService.method.createProduct)

  protected readonly save = async (values: ProductFormValues): Promise<Product | undefined> => {
    const fields = productFields(values)
    try {
      const { product } = await this.idempotency.run(fingerprintOf(fields), (idempotencyKey) =>
        this.create.mutate({ fields, idempotencyKey }),
      )
      this.store(product)
      return product
    } catch {
      // Shown by the form; the idempotency key stays for a retry of the same input.
      return undefined
    }
  }

  protected readonly open = (product: Product) =>
    this.router.navigate(['/admin/products', product.id], { queryParams: { created: true, tab: 'photos' } })
}
