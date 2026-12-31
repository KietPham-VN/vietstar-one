import { ChangeDetectionStrategy, Component, effect, inject } from '@angular/core'
import { ANALYTICS_ID } from '../../core/analytics/analytics-id'
import { DocumentMeta } from '../../core/seo/document-meta'
import { PageHeader } from '../../shared/ui/page-header'
import { EmptyState } from '../../shared/ui/states'
import { injectResponseStatus, injectSiteContact } from '../site'
import { AnalyticsConsent } from './analytics-consent'

/**
 * What is measured on the website, and the place to change one's mind. Where the environment has no analytics there is
 * nothing to tell, and the page does not exist. The text is part of the consent: change it together with what
 * website-analytics.ts sends, and have it checked against the law on personal data (vietstar-docs:website-analytics).
 */
@Component({
  selector: 'vs-privacy-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PageHeader, EmptyState],
  template: `
    @if (enabled) {
      <vs-page-header title="Quyền riêng tư" description="Website này ghi nhận gì khi bạn ghé thăm, và cách bạn thay đổi lựa chọn." />
      <div class="max-w-3xl space-y-8 text-body-md text-foreground">
        <section aria-labelledby="privacy-choice" class="space-y-3 rounded-md border border-border bg-surface p-4">
          <h2 id="privacy-choice" class="text-headline-sm">Lựa chọn của bạn</h2>
          <p role="status">
            @switch (consent.choice()) {
              @case ('granted') {
                Bạn đang cho phép Google Analytics.
              }
              @case ('denied') {
                Bạn đã từ chối Google Analytics.
              }
              @default {
                Bạn chưa chọn. Google Analytics đang tắt.
              }
            }
          </p>
          <div class="flex flex-wrap gap-2">
            <button type="button" class="vs-button vs-button-secondary" (click)="consent.choose('denied')">Từ chối</button>
            <button type="button" class="vs-button vs-button-secondary" (click)="consent.choose('granted')">Đồng ý</button>
          </div>
        </section>
        <section aria-labelledby="privacy-collected" class="space-y-3">
          <h2 id="privacy-collected" class="text-headline-sm">Khi bạn đồng ý</h2>
          <p>
            Website gửi cho Google Analytics, dịch vụ của Google, để Vietstar biết trang nào được xem nhiều và khách đến từ đâu. Google có
            thể xử lý dữ liệu này ở ngoài Việt Nam. Dữ liệu gồm:
          </p>
          <ul class="list-disc space-y-1 pl-5">
            <li>Trang chủ, trang danh mục và trang sản phẩm bạn đã mở, và website đã dẫn bạn đến đây.</li>
            <li>Việc bạn có tìm kiếm, lọc sản phẩm, bấm gọi, nhắn Zalo, gửi email hoặc mở trang liên hệ hay không.</li>
            <li>Loại thiết bị, trình duyệt, ngôn ngữ, và vị trí ước chừng mà Google suy ra từ địa chỉ mạng.</li>
            <li>Một mã ngẫu nhiên trong cookie để nhận ra trình duyệt của bạn, giữ tối đa 12 tháng kể từ lần ghé thăm gần nhất.</li>
          </ul>
        </section>
        <section aria-labelledby="privacy-not-collected" class="space-y-3">
          <h2 id="privacy-not-collected" class="text-headline-sm">Không gửi cho Google</h2>
          <ul class="list-disc space-y-1 pl-5">
            <li>Họ tên, số điện thoại, email và nội dung bạn nhập vào biểu mẫu.</li>
            <li>Từ khóa bạn tìm.</li>
            <li>Dữ liệu dành cho quảng cáo.</li>
          </ul>
          <p>Trang liên hệ và các trang dành cho nhân viên không được ghi nhận.</p>
        </section>
        <section aria-labelledby="privacy-change" class="space-y-3">
          <h2 id="privacy-change" class="text-headline-sm">Đổi ý</h2>
          <p>
            Bạn có thể từ chối bất cứ lúc nào bằng nút ở trên. Website ngừng gửi dữ liệu ngay và xóa cookie của Google Analytics trên trình
            duyệt này. Website vẫn dùng được như bình thường.
          </p>
        </section>
      </div>
    } @else {
      <vs-empty-state title="Không tìm thấy trang." />
    }
  `,
})
export class PrivacyPage {
  protected readonly enabled = inject(ANALYTICS_ID) !== ''
  protected readonly consent = inject(AnalyticsConsent)

  constructor() {
    const contact = injectSiteContact()
    const meta = inject(DocumentMeta)
    if (!this.enabled) injectResponseStatus()(404)
    effect(() => {
      const siteName = contact.siteName()
      meta.apply({
        title: `${this.enabled ? 'Quyền riêng tư' : 'Không tìm thấy trang'} | ${siteName}`,
        description: this.enabled
          ? `Website của ${siteName} ghi nhận gì khi bạn ghé thăm, và cách bạn thay đổi lựa chọn.`
          : 'Trang này không tồn tại.',
        canonicalPath: this.enabled ? '/privacy' : null,
        siteName,
      })
    })
  }
}
