import { ChangeDetectionStrategy, Component, signal } from '@angular/core'
import { RouterLink } from '@angular/router'
import { LucideRefreshCw, LucideTrash } from '@lucide/angular'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzCheckboxModule } from 'ng-zorro-antd/checkbox'
import { Dialog } from '../../../app/shared/ui/dialog'
import { Hint } from '../../../app/shared/ui/hint'
import { PageHeader, Panel } from '../../../app/shared/ui/page-header'

/** The three uses of `vsHint`, and where it has to fit: a page edge, a scrolling table and a dialog. */
@Component({
  selector: 'vs-hints-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, LucideRefreshCw, LucideTrash, NzButtonModule, NzCheckboxModule, Dialog, Hint, PageHeader, Panel],
  template: `
    <vs-page-header title="Gợi ý khi trỏ chuột hoặc dùng bàn phím" description="Chỉ dùng khi màn hình chưa nói hết điều cần biết.">
      <button vsActions nz-button nzType="text" type="button" vsHint aria-label="Tải lại danh sách sản phẩm">
        <svg lucideRefreshCw class="size-4" aria-hidden="true"></svg>
      </button>
    </vs-page-header>
    <div class="space-y-4">
      <vs-panel title="Chữ bị cắt" description="Gợi ý chỉ hiện khi chữ không đủ chỗ.">
        <div class="grid grid-cols-2 gap-4 px-panel py-4 text-body-md">
          <a routerLink="/" vsHint class="truncate text-primary hover:underline" data-testid="cut-link">{{ name }}</a>
          <span vsHint class="truncate text-foreground" data-testid="cut-text">{{ name }}</span>
          <a routerLink="/" vsHint class="flex items-center gap-2 text-primary hover:underline" data-testid="cut-label">
            <svg lucideRefreshCw class="size-4 shrink-0" aria-hidden="true"></svg><span class="truncate">{{ name }}</span>
          </a>
        </div>
      </vs-panel>
      <vs-panel title="Chi tiết thêm" description="Nhãn là bản tóm tắt; gợi ý nói đầy đủ và trình đọc màn hình đọc như mô tả.">
        <div class="px-panel py-4">
          <label nz-checkbox vsHint="Vô hiệu hóa và kích hoạt lại tài khoản">Khóa / mở khóa</label>
        </div>
      </vs-panel>
      <vs-panel title="Bảng cuộn ngang">
        <div class="overflow-x-auto" tabindex="0" role="region" aria-label="Bảng ảnh sản phẩm" data-testid="scroller">
          <table class="w-full min-w-240 text-body-md">
            <caption class="sr-only">
              Ảnh sản phẩm
            </caption>
            <thead>
              <tr class="border-b border-border text-left">
                <th scope="col" class="px-4 py-2">Ảnh</th>
                <th scope="col" class="px-4 py-2 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody>
              @for (photo of photos; track photo) {
                <tr class="border-b border-border last:border-b-0 hover:bg-surface-subtle">
                  <td class="px-4 py-2" [attr.data-testid]="'row-' + photo">Ảnh {{ photo }}</td>
                  <td class="px-4 py-2 text-right">
                    <button nz-button nzType="text" type="button" vsHint [attr.aria-label]="'Xóa ảnh ' + photo">
                      <svg lucideTrash class="size-4" aria-hidden="true"></svg>
                    </button>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      </vs-panel>
      <button nz-button type="button" (click)="open.set(true)">Mở hộp thoại</button>
    </div>
    <vs-dialog title="Dòng công thức" [open]="open()" (closed)="open.set(false)">
      <button nz-button nzType="text" type="button" vsHint aria-label="Bỏ dòng 1">
        <svg lucideTrash class="size-4" aria-hidden="true"></svg>
      </button>
      <button vsDialogActions nz-button type="button" (click)="open.set(false)">Đóng</button>
    </vs-dialog>
  `,
})
export class HintsPage {
  protected readonly name = 'Cà phê hạt rang mộc Buôn Ma Thuột, túi một ki-lô-gam'
  protected readonly photos = [1, 2, 3]
  protected readonly open = signal(false)
}
