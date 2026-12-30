import { ChangeDetectionStrategy, Component, inject, RESPONSE_INIT } from '@angular/core'
import { RouterLink } from '@angular/router'

/** A wrong address of the website, inside its frame: header, menu and contact details stay. The server answers 404. */
@Component({
  selector: 'vs-not-found-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  host: { class: 'flex flex-col items-center gap-3 py-12 text-center' },
  template: `
    <h1 class="text-headline-lg text-foreground">Không tìm thấy trang</h1>
    <p class="max-w-md text-body-md text-muted">Trang bạn tìm không tồn tại hoặc đã được chuyển đi.</p>
    <div class="mt-3 flex flex-wrap justify-center gap-3">
      <a routerLink="/products" class="vs-button vs-button-primary">Xem sản phẩm</a>
      <a routerLink="/contact" class="vs-button vs-button-secondary">Liên hệ Vietstar</a>
    </div>
  `,
})
export class NotFoundPage {
  constructor() {
    const response = inject(RESPONSE_INIT, { optional: true })
    if (response) response.status = 404
  }
}
