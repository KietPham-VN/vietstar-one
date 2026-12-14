import { ChangeDetectionStrategy, Component, inject } from '@angular/core'
import { RouterLink } from '@angular/router'
import { RESPONSE_INIT } from '@angular/core'
import { EmptyState } from '../../shared/ui/states'

@Component({
  selector: 'vs-not-found-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, EmptyState],
  template: `
    <main id="main" class="flex min-h-svh items-center justify-center bg-background p-8">
      <vs-empty-state title="Không tìm thấy trang" description="Trang bạn tìm không tồn tại hoặc đã bị di chuyển.">
        <a routerLink="/" class="vs-button vs-button-secondary vs-button-sm">Trang chủ</a>
      </vs-empty-state>
    </main>
  `,
})
export class NotFoundPage {
  constructor() {
    const response = inject(RESPONSE_INIT, { optional: true })
    if (response) response.status = 404
  }
}
