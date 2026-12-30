import type { Route } from '@angular/router'

export interface Example {
  /** The address in the gallery; its first part names the page's `data-testid`. */
  readonly path: string
  readonly label: string
  readonly shows: string
  /** The code to extend, from the repository root. */
  readonly source: string
  readonly load: NonNullable<Route['loadComponent']>
  /** The POS and the public website have frames and scales of their own. */
  readonly scope?: 'pos' | 'storefront'
}

const STARTERS = 'apps/web/src/testing/gallery/starters'

export const EXAMPLES: readonly Example[] = [
  {
    path: 'foundations',
    label: 'Chữ, khoảng cách, điều khiển',
    shows: 'Cỡ chữ và khoảng cách theo vai trò; nút và ô nhập của nhân viên đặt cạnh cỡ cảm ứng của POS.',
    source: 'packages/design-tokens/tokens.json',
    load: () => import('./pages/foundations-page').then((m) => m.FoundationsPage),
  },
  {
    path: 'staff-list',
    label: 'Danh sách',
    shows: 'Thanh lọc, sắp xếp, bảng, phân trang, trạng thái trống và không khớp bộ lọc.',
    source: `${STARTERS}/staff-list.ts`,
    load: () => import('./starters/staff-list').then((m) => m.StaffListStarter),
  },
  {
    path: 'staff-form',
    label: 'Biểu mẫu',
    shows: 'Trường bắt buộc, đơn vị, gợi ý, lỗi tại trường và hàng nút gửi.',
    source: `${STARTERS}/staff-form.ts`,
    load: () => import('./starters/staff-form').then((m) => m.StaffFormStarter),
  },
  {
    path: 'staff-detail/p-01',
    label: 'Chi tiết và xác nhận',
    shows: 'Trang chi tiết với hành động nguy hiểm và hộp thoại xác nhận.',
    source: `${STARTERS}/staff-detail.ts`,
    load: () => import('./starters/staff-detail').then((m) => m.StaffDetailStarter),
  },
  {
    path: 'report',
    label: 'Báo cáo',
    shows: 'Màn hình Doanh thu trong ngày của ứng dụng: tổng, biểu đồ thanh và các giao dịch phía sau.',
    source: 'apps/web/src/app/features/operations/figures/figures-page.ts',
    load: () => import('../../app/features/operations/figures/figures-page').then((m) => m.FiguresPage),
  },
  {
    path: 'leads',
    label: 'Danh sách hai bố cục',
    shows: 'Màn hình Khách để lại số của ứng dụng: bảng từ 1280 px, thẻ xếp chồng khi hẹp hơn.',
    source: 'apps/web/src/app/features/catalog/leads/leads-page.ts',
    load: () => import('../../app/features/catalog/leads/leads-page').then((m) => m.LeadsPage),
  },
  {
    path: 'states',
    label: 'Trạng thái dữ liệu',
    shows: 'Tải lần đầu, làm mới, đang gửi, người khác vừa sửa, trống, không khớp, thử lại, bị từ chối và hết phiên.',
    source: 'apps/web/src/testing/gallery/pages/states-page.ts',
    load: () => import('./pages/states-page').then((m) => m.StatesPage),
  },
  {
    path: 'hints',
    label: 'Gợi ý',
    shows: 'Gợi ý cho nút chỉ có biểu tượng, chữ bị cắt và chi tiết thêm; trong bảng và hộp thoại.',
    source: 'apps/web/src/app/shared/ui/hint.ts',
    load: () => import('./pages/hints-page').then((m) => m.HintsPage),
  },
  {
    path: 'pos-sheet',
    label: 'Phiếu thêm món POS',
    shows: 'Hộp thoại thêm món ở cỡ cảm ứng, mở từ ô món.',
    source: 'apps/web/src/app/features/pos/add-item-dialog.ts',
    load: () => import('./pages/pos-sheet-page').then((m) => m.PosSheetPage),
    scope: 'pos',
  },
  {
    path: 'public-card',
    label: 'Thẻ sản phẩm website',
    shows: 'Thẻ sản phẩm công khai: có ảnh, chưa có ảnh, tên dài và giá liên hệ.',
    source: 'apps/web/src/app/features/site/catalog-ui.ts',
    load: () => import('./pages/public-card-page').then((m) => m.PublicCardPage),
    scope: 'storefront',
  },
]
