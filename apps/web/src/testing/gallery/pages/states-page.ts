import { NgTemplateOutlet } from '@angular/common'
import { ChangeDetectionStrategy, Component, signal } from '@angular/core'
import { RouterLink } from '@angular/router'
import { Code, ConnectError } from '@connectrpc/connect'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { ChangedElsewhereAlert, ErrorAlert } from '../../../app/shared/ui/alerts'
import { FormFieldFrame } from '../../../app/shared/ui/form-field'
import { PageHeader, Panel } from '../../../app/shared/ui/page-header'
import { type QueryLike, QueryState } from '../../../app/shared/ui/query-state'
import { EmptyState, PermissionDeniedState, SessionExpiredBanner } from '../../../app/shared/ui/states'

/** A query held in one state: loading, or failed with `error`; with `data` it keeps what it showed before. */
function held(error?: ConnectError, data = false): QueryLike {
  return {
    isPending: signal(!error && !data),
    isError: signal(!!error),
    error: signal(error),
    isFetching: signal(!error),
    isOutdated: signal(!!error && data),
    refetch: () => undefined,
  }
}

/**
 * Every data state side by side, each with an address of its own (`/states#refresh`) and a `data-testid`
 * (`state-refresh`). When to use which: the decision table of vietstar-docs:screen-patterns.
 */
@Component({
  selector: 'vs-gallery-states',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ChangedElsewhereAlert,
    NgTemplateOutlet,
    RouterLink,
    NzButtonModule,
    NzInputModule,
    EmptyState,
    ErrorAlert,
    FormFieldFrame,
    PageHeader,
    Panel,
    PermissionDeniedState,
    QueryState,
    SessionExpiredBanner,
  ],
  template: `
    <vs-page-header title="Trạng thái dữ liệu" description="Mỗi trạng thái nói điều gì đang xảy ra và bước tiếp theo." />
    <div class="grid items-start gap-section xl:grid-cols-2">
      <vs-panel id="first-load" data-testid="state-first-load" title="Tải lần đầu" description="Chưa có gì để hiển thị.">
        <vs-query-state [query]="loading" [skeleton]="{ columns: 3, rows: 4 }"><ng-template /></vs-query-state>
      </vs-panel>

      <vs-panel id="refresh" data-testid="state-refresh" title="Làm mới" description="Dữ liệu cũ vẫn ở trên màn hình.">
        <vs-query-state [query]="refreshing">
          <ng-template><ng-container [ngTemplateOutlet]="rows" /></ng-template>
        </vs-query-state>
      </vs-panel>

      <vs-panel id="outdated" data-testid="state-outdated" title="Dữ liệu cũ" description="Làm mới hỏng, còn dữ liệu của lần tải trước.">
        <vs-query-state [query]="outdated">
          <ng-template><ng-container [ngTemplateOutlet]="rows" /></ng-template>
        </vs-query-state>
      </vs-panel>

      <vs-panel id="submitting" data-testid="state-submitting" title="Đang gửi" description="Khóa biểu mẫu đến khi máy chủ trả lời.">
        <fieldset disabled class="p-panel">
          <vs-form-field label="Tên chi nhánh" for="state-branch">
            <input nz-input id="state-branch" value="Chi nhánh Nguyễn Thị Minh Khai" />
          </vs-form-field>
        </fieldset>
        <div class="flex justify-end gap-actions border-t border-border bg-surface-subtle px-panel py-bar">
          <button nz-button nzType="primary" type="button" [nzLoading]="true">Lưu thay đổi</button>
        </div>
      </vs-panel>

      <vs-panel id="empty" data-testid="state-empty" title="Trống" description="Chưa có bản ghi nào, không có bộ lọc.">
        <vs-empty-state title="Chưa có sản phẩm nào" description="Thêm sản phẩm đầu tiên để bắt đầu.">
          <a nz-button nzType="primary" routerLink="/staff-form">Thêm sản phẩm</a>
        </vs-empty-state>
      </vs-panel>

      <vs-panel id="no-match" data-testid="state-no-match" title="Không khớp bộ lọc" description="Có dữ liệu, nhưng bộ lọc loại hết.">
        <vs-empty-state title="Không có sản phẩm phù hợp với bộ lọc" description="Bỏ bớt bộ lọc hoặc tìm bằng từ khác.">
          <button nz-button type="button">Xóa bộ lọc</button>
        </vs-empty-state>
      </vs-panel>

      <vs-panel id="retry" data-testid="state-retry" title="Tải hỏng, thử lại" description="Không tải được và chưa có dữ liệu cũ.">
        <vs-query-state [query]="unavailable"><ng-template /></vs-query-state>
      </vs-panel>

      <vs-panel id="save-failed" data-testid="state-save-failed" title="Gửi hỏng" description="Giữ nguyên nội dung đã nhập.">
        <div class="space-y-section p-panel">
          <vs-error-alert [error]="unavailable.error()" />
          <vs-error-alert [error]="conflict" />
        </div>
      </vs-panel>

      <vs-panel
        id="changed-elsewhere"
        data-testid="state-changed-elsewhere"
        title="Người khác vừa sửa"
        description="Báo khi trang nhận được bản mới hơn, kể cả lúc đang nhập."
      >
        <div class="space-y-section p-panel">
          <vs-changed-elsewhere-alert [baseline]="edited" />
          <vs-form-field label="Số điện thoại" for="state-phone">
            <input nz-input id="state-phone" value="028 0000 0000" />
          </vs-form-field>
        </div>
      </vs-panel>

      <vs-panel id="denied" data-testid="state-denied" title="Bị từ chối" description="Người dùng không có quyền xem.">
        <vs-permission-denied-state [compact]="true" needed="Xem sản phẩm" />
      </vs-panel>

      <vs-panel id="session-expired" data-testid="state-session-expired" title="Hết phiên" description="Hiện ở trang đăng nhập.">
        <div class="p-panel"><vs-session-expired-banner /></div>
      </vs-panel>
    </div>
    <ng-template #rows>
      <ul class="divide-y divide-border" aria-label="Tồn kho mẫu">
        @for (row of stock; track row.name) {
          <li class="flex justify-between gap-4 px-panel py-bar">
            <span>{{ row.name }}</span><span class="tabular-nums">{{ row.quantity }}</span>
          </li>
        }
      </ul>
    </ng-template>
  `,
})
export class StatesPage {
  protected readonly loading = held()
  protected readonly refreshing = held(undefined, true)
  protected readonly outdated = held(new ConnectError('unavailable', Code.Unavailable), true)
  protected readonly unavailable = held(new ConnectError('unavailable', Code.Unavailable))
  protected readonly conflict = new ConnectError('changed elsewhere', Code.Aborted)
  protected readonly edited = { changedElsewhere: signal(true), discard: () => undefined }
  protected readonly stock = [
    { name: 'Cà phê hạt', quantity: '12.840 g' },
    { name: 'Sữa tươi', quantity: '8.500,5 ml' },
    { name: 'Đá viên', quantity: '3.200 g' },
  ]
}
