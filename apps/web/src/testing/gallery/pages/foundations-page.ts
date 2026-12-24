import { ChangeDetectionStrategy, Component } from '@angular/core'
import { LucidePlus, LucideTrash } from '@lucide/angular'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { FormFieldFrame } from '../../../app/shared/ui/form-field'
import { PageHeader, Panel } from '../../../app/shared/ui/page-header'

/** The classes are written out in full, so Tailwind finds them. */
const TEXT = [
  { role: 'Tiêu đề trang', name: 'text-headline-lg', style: 'text-headline-lg' },
  { role: 'Số liệu chính', name: 'text-headline-md', style: 'text-headline-md tabular-nums' },
  { role: 'Tiêu đề khối, hộp thoại', name: 'text-headline-sm', style: 'text-headline-sm' },
  { role: 'Nội dung', name: 'text-body-md', style: 'text-body-md' },
  { role: 'Gợi ý, chú thích, lỗi tại trường', name: 'text-body-sm', style: 'text-body-sm text-muted' },
  { role: 'Nhãn trường, nút', name: 'text-label-lg', style: 'text-label-lg' },
  { role: 'Nhãn bộ lọc, tên số liệu', name: 'text-label-md', style: 'text-label-md text-muted' },
  { role: 'Mã kỹ thuật', name: 'font-mono text-mono-sm', style: 'font-mono text-mono-sm' },
] as const

const SPACING = [
  { name: 'section', use: 'Giữa tiêu đề trang, thanh lọc và các khối', bar: 'w-section' },
  { name: 'panel', use: 'Lề ngang của khối; lề của biểu mẫu', bar: 'w-panel' },
  { name: 'bar', use: 'Thanh lọc; lề dọc đầu khối và hàng nút', bar: 'w-bar' },
  { name: 'fields', use: 'Giữa các trường của biểu mẫu', bar: 'w-fields' },
  { name: 'actions', use: 'Giữa các nút cạnh nhau', bar: 'w-actions' },
  { name: 'dialog', use: 'Lề ngang của hộp thoại', bar: 'w-dialog' },
  { name: 'pos-gap', use: 'Giữa hai vùng chạm của POS', bar: 'w-pos-gap' },
] as const

@Component({
  selector: 'vs-gallery-foundations',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucidePlus, LucideTrash, NzButtonModule, NzInputModule, FormFieldFrame, PageHeader, Panel],
  template: `
    <vs-page-header title="Chữ, khoảng cách, điều khiển" description="Vai trò lấy từ token chung; không tự đặt cỡ hay màu mới." />
    <div class="grid items-start gap-section xl:grid-cols-2">
      <vs-panel title="Cỡ chữ" data-testid="foundations-text">
        <ul class="divide-y divide-border">
          @for (row of text; track row.name) {
            <li class="flex flex-wrap items-baseline justify-between gap-x-4 px-panel py-2">
              <span [class]="row.style">{{ row.role }}</span>
              <code class="font-mono text-mono-sm text-muted">{{ row.name }}</code>
            </li>
          }
        </ul>
      </vs-panel>
      <vs-panel title="Khoảng cách" data-testid="foundations-spacing">
        <ul class="divide-y divide-border">
          @for (row of spacing; track row.name) {
            <li class="flex items-center gap-4 px-panel py-2">
              <span class="flex w-dialog shrink-0"><span class="h-3 bg-primary" [class]="row.bar"></span></span>
              <code class="w-20 shrink-0 font-mono text-mono-sm">{{ row.name }}</code>
              <span class="min-w-0 text-muted">{{ row.use }}</span>
            </li>
          }
        </ul>
      </vs-panel>
      <vs-panel title="Điều khiển của nhân viên" description="Ô nhập và nút 36 px, nút trong hàng 32 px." data-testid="controls-staff">
        <div class="space-y-section p-panel">
          <vs-form-field label="Số lượng nhập kho theo chứng từ của nhà cung cấp (kg)" for="staff-quantity" hint="Ví dụ 12,5.">
            <input nz-input id="staff-quantity" inputmode="decimal" class="text-right tabular-nums" />
          </vs-form-field>
          <div class="flex flex-wrap gap-actions">
            <button nz-button nzType="primary" type="button"><svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm</button>
            <button nz-button type="button">Hủy</button>
            <button nz-button nzDanger type="button">Xóa</button>
            <button nz-button type="button" disabled>Không dùng được</button>
            <button nz-button nzType="link" nzSize="small" type="button">Nút trong hàng</button>
          </div>
        </div>
      </vs-panel>
      <!-- The POS scope: the same markup is larger inside it. -->
      <section class="vs-pos rounded-md border border-border bg-surface" aria-labelledby="controls-pos-title" data-testid="controls-pos">
        <div class="border-b border-border px-panel py-bar">
          <h2 id="controls-pos-title" class="text-headline-sm">Điều khiển của POS</h2>
          <p class="m-0 text-body-sm text-muted">Trong vùng <code>vs-pos</code>: 48 px, nút nhỏ 44 px, cách nhau 8 px.</p>
        </div>
        <div class="space-y-section p-panel">
          <div class="space-y-2">
            <label for="pos-note" class="block text-label-lg">Ghi chú cho quầy pha chế</label>
            <input id="pos-note" class="h-control w-full rounded-sm border border-border-strong bg-surface px-3" />
          </div>
          <div class="flex flex-wrap gap-pos-gap">
            <button type="button" class="vs-button vs-button-primary">Thêm món</button>
            <button type="button" class="vs-button vs-button-secondary">Hủy</button>
            <button type="button" class="vs-button vs-button-secondary w-control-sm px-0" aria-label="Xóa ghi chú">
              <svg lucideTrash aria-hidden="true"></svg>
            </button>
          </div>
        </div>
      </section>
    </div>
  `,
})
export class FoundationsPage {
  protected readonly text = TEXT
  protected readonly spacing = SPACING
}
