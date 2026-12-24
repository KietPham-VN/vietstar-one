import { ChangeDetectionStrategy, Component } from '@angular/core'
import { RouterLink } from '@angular/router'
import { PageHeader, Panel } from '../../../app/shared/ui/page-header'
import { EXAMPLES } from '../examples'

@Component({
  selector: 'vs-gallery-index',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, PageHeader, Panel],
  template: `
    <vs-page-header
      title="Mẫu màn hình"
      description="Thành phần thật của ứng dụng với dữ liệu giả lập. Chọn mẫu gần nhất rồi mở rộng từ mã nguồn của mẫu đó."
    />
    <div class="space-y-section">
      <vs-panel>
        <ul class="divide-y divide-border">
          @for (example of examples; track example.path) {
            <li class="space-y-1 px-panel py-bar">
              <a [routerLink]="'/' + example.path" class="text-label-lg text-primary hover:underline">{{ example.label }}</a>
              <p class="m-0 text-body-md">{{ example.shows }}</p>
              <code class="block font-mono text-mono-sm break-all text-muted">{{ example.source }}</code>
            </li>
          }
        </ul>
      </vs-panel>
      <vs-panel title="Trang đăng nhập (Keycloak)" description="Ứng dụng riêng, dùng chung token màu và chữ.">
        <div class="space-y-1 px-panel py-bar">
          <a href="http://127.0.0.1:4210/?page=login.ftl" class="text-label-lg text-primary hover:underline">Mở trang đăng nhập mẫu</a>
          <p class="m-0 text-body-md">Chạy <code class="font-mono text-mono-sm">task theme:dev</code> trước khi mở.</p>
          <code class="block font-mono text-mono-sm break-all text-muted">apps/keycloak-theme/src/login/pages/login</code>
        </div>
      </vs-panel>
    </div>
  `,
})
export class IndexPage {
  protected readonly examples = EXAMPLES
}
