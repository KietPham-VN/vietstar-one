import { ChangeDetectionStrategy, Component, inject, RESPONSE_INIT } from '@angular/core'
import { RouterLink } from '@angular/router'
import { EmptyState } from '../../shared/ui/states'

/** A wrong address of the website, inside its frame: header, menu and contact details stay. The server answers 404. */
@Component({
  selector: 'vs-not-found-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, EmptyState],
  template: `
    <h1 class="text-headline-lg text-foreground">Không tìm thấy trang</h1>
    <vs-empty-state title="Địa chỉ này không có trang nào" description="Trang có thể đã được chuyển đi hoặc địa chỉ bị gõ sai.">
      <div class="flex flex-wrap justify-center gap-3">
        <a routerLink="/products" class="vs-button vs-button-primary">Xem sản phẩm</a>
        <a routerLink="/contact" class="vs-button vs-button-secondary">Liên hệ Vietstar</a>
      </div>
    </vs-empty-state>
  `,
})
export class NotFoundPage {
  constructor() {
    const response = inject(RESPONSE_INIT, { optional: true })
    if (response) response.status = 404
  }
}
