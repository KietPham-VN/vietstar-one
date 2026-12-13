import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core'
import { form, FormField, maxLength, submit, validate } from '@angular/forms/signals'
import type { SiteContact } from '@vietstar/api-client/catalog'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { SiteSettingsService } from '@vietstar/api-client/catalog/site'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzMessageService } from 'ng-zorro-antd/message'
import { formatTimestamp } from '../../../core/format/format'
import { isContactEmail, isContactPhone, isMapUrl } from '../../../core/format/validation'
import { signalFormBaseline } from '../../../core/forms/edit-baseline'
import { injectMutation, injectQuery, invalidateServices } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { ChangedElsewhereAlert, ErrorAlert } from '../../../shared/ui/alerts'
import { describedBy, FormFieldFrame, shownError } from '../../../shared/ui/form-field'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'

const message = (text: string | undefined) => (text ? { kind: 'invalid', message: text } : undefined)
const tooLong = (value: string, limit: number) => (Array.from(value.trim()).length > limit ? `Tối đa ${limit} ký tự.` : undefined)
const PHONE_ERROR = 'Nhập 8–15 chữ số; có thể dùng khoảng trắng và các ký tự + ( ) . -'
const MAP_ERROR = 'Liên kết phải bắt đầu bằng https:// và không chứa khoảng trắng.'

export function phoneError(value: string): string | undefined {
  return isContactPhone(value) ? tooLong(value, 40) : PHONE_ERROR
}

export function mapUrlError(value: string): string | undefined {
  const url = value.trim()
  if (url && !url.startsWith('https://')) return MAP_ERROR
  return tooLong(value, 500) ?? (isMapUrl(value) ? undefined : MAP_ERROR)
}

type ContactValues = Pick<SiteContact, 'companyName' | 'phone' | 'email' | 'address' | 'businessHours' | 'mapUrl' | 'zaloPhone'>

@Component({
  selector: 'vs-site-contact-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormField, NzButtonModule, NzInputModule, ChangedElsewhereAlert, ErrorAlert, FormFieldFrame, Panel],
  template: `
    <vs-panel title="Thông tin liên hệ" [description]="'Cập nhật lần cuối: ' + (contact().updatedAt ? updatedAt() : 'Chưa được thiết lập')">
      <form novalidate (submit)="$event.preventDefault(); save()">
        <div class="space-y-4 p-4">
          <vs-changed-elsewhere-alert [baseline]="baseline" />
          @if (update.error()) {
            <vs-error-alert [error]="update.error()" />
          }
          <div class="grid gap-4 sm:grid-cols-2">
            <vs-form-field class="sm:col-span-2" label="Tên đơn vị" for="site-company" [error]="err.companyName()">
              <input
                nz-input
                id="site-company"
                [formField]="model.companyName"
                [attr.aria-invalid]="!!err.companyName()"
                [attr.aria-describedby]="describedBy('site-company', err.companyName())"
              />
            </vs-form-field>
            <vs-form-field label="Điện thoại" for="site-phone" [error]="err.phone()">
              <input
                nz-input
                id="site-phone"
                type="tel"
                autocomplete="off"
                class="tabular-nums"
                [formField]="model.phone"
                [attr.aria-invalid]="!!err.phone()"
                [attr.aria-describedby]="describedBy('site-phone', err.phone())"
              />
            </vs-form-field>
            <vs-form-field label="Số Zalo" for="site-zalo" [error]="err.zaloPhone()" [hint]="zaloHint">
              <input
                nz-input
                id="site-zalo"
                type="tel"
                autocomplete="off"
                class="tabular-nums"
                [formField]="model.zaloPhone"
                [attr.aria-invalid]="!!err.zaloPhone()"
                [attr.aria-describedby]="describedBy('site-zalo', err.zaloPhone(), zaloHint)"
              />
            </vs-form-field>
            <vs-form-field label="Email" for="site-email" [error]="err.email()">
              <input
                nz-input
                id="site-email"
                type="email"
                autocomplete="off"
                [formField]="model.email"
                [attr.aria-invalid]="!!err.email()"
                [attr.aria-describedby]="describedBy('site-email', err.email())"
              />
            </vs-form-field>
            <vs-form-field class="sm:col-span-2" label="Địa chỉ" for="site-address" [error]="err.address()">
              <textarea
                nz-input
                id="site-address"
                rows="3"
                [formField]="model.address"
                [attr.aria-invalid]="!!err.address()"
                [attr.aria-describedby]="describedBy('site-address', err.address())"
              ></textarea>
            </vs-form-field>
            <vs-form-field class="sm:col-span-2" label="Giờ làm việc" for="site-hours" [error]="err.businessHours()">
              <textarea
                nz-input
                id="site-hours"
                rows="2"
                [formField]="model.businessHours"
                [attr.aria-invalid]="!!err.businessHours()"
                [attr.aria-describedby]="describedBy('site-hours', err.businessHours())"
              ></textarea>
            </vs-form-field>
            <vs-form-field class="sm:col-span-2" label="Liên kết bản đồ" for="site-map" [error]="err.mapUrl()" [hint]="mapHint">
              <input
                nz-input
                id="site-map"
                type="url"
                [formField]="model.mapUrl"
                [attr.aria-invalid]="!!err.mapUrl()"
                [attr.aria-describedby]="describedBy('site-map', err.mapUrl(), mapHint)"
              />
            </vs-form-field>
          </div>
          <button nz-button nzType="primary" type="submit" [nzLoading]="model().submitting()">
            {{ model().submitting() ? 'Đang lưu…' : 'Lưu' }}
          </button>
        </div>
      </form>
    </vs-panel>
  `,
})
export class SiteContactForm {
  readonly contact = input.required<SiteContact>()
  private readonly notify = inject(NzMessageService)
  private readonly queryClient = inject(QueryClient)
  protected readonly update = injectMutation(SiteSettingsService.method.updateSiteContact)
  protected readonly describedBy = describedBy
  protected readonly zaloHint = 'Số điện thoại đã đăng ký Zalo. Website hiển thị nút “Nhắn Zalo” khi có số này.'
  protected readonly mapHint = 'Đường dẫn https:// tới bản đồ, ví dụ Google Maps.'
  protected readonly updatedAt = computed(() => formatTimestamp(this.contact().updatedAt))

  private readonly values = signal<ContactValues>({
    companyName: '',
    phone: '',
    email: '',
    address: '',
    businessHours: '',
    mapUrl: '',
    zaloPhone: '',
  })
  protected readonly model = form(this.values, (path) => {
    maxLength(path.companyName, 200)
    maxLength(path.phone, 40)
    maxLength(path.zaloPhone, 40)
    maxLength(path.email, 254)
    maxLength(path.address, 500)
    maxLength(path.businessHours, 200)
    maxLength(path.mapUrl, 500)
    validate(path.companyName, ({ value }) => message(tooLong(value(), 200)))
    validate(path.phone, ({ value }) => message(phoneError(value())))
    validate(path.zaloPhone, ({ value }) => message(phoneError(value())))
    validate(path.email, ({ value }) => message(isContactEmail(value()) ? undefined : 'Địa chỉ email không hợp lệ.'))
    validate(path.address, ({ value }) => message(tooLong(value(), 500)))
    validate(path.businessHours, ({ value }) => message(tooLong(value(), 200)))
    validate(path.mapUrl, ({ value }) => message(mapUrlError(value())))
  })
  protected readonly baseline = signalFormBaseline(this.values, this.model)
  protected readonly err = {
    companyName: () => shownError(this.model.companyName()),
    phone: () => shownError(this.model.phone()),
    zaloPhone: () => shownError(this.model.zaloPhone()),
    email: () => shownError(this.model.email()),
    address: () => shownError(this.model.address()),
    businessHours: () => shownError(this.model.businessHours()),
    mapUrl: () => shownError(this.model.mapUrl()),
  }

  constructor() {
    effect(() => {
      const c = this.contact()
      const saved: ContactValues = {
        companyName: c.companyName,
        phone: c.phone,
        email: c.email,
        address: c.address,
        businessHours: c.businessHours,
        mapUrl: c.mapUrl,
        zaloPhone: c.zaloPhone,
      }
      untracked(() => {
        this.baseline.sync(saved, c.version)
      })
    })
  }

  protected save(): void {
    const expectedVersion = this.baseline.version()
    void submit(this.model, async () => {
      const v = this.values()
      try {
        await this.update.mutate({
          expectedVersion,
          companyName: v.companyName.trim(),
          phone: v.phone.trim(),
          email: v.email.trim().toLowerCase(),
          address: v.address.trim(),
          businessHours: v.businessHours.trim(),
          mapUrl: v.mapUrl.trim(),
          zaloPhone: v.zaloPhone.trim(),
        })
        this.notify.success('Đã lưu thông tin liên hệ.')
        await invalidateServices(this.queryClient, PublicCatalogService)
      } catch {
        // Shown by the error alert.
      }
      return undefined
    })
  }
}

@Component({
  selector: 'vs-site-contact-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PageHeader, QueryState, SiteContactForm],
  host: { class: 'block max-w-3xl' },
  template: `
    <vs-page-header
      title="Thông tin liên hệ"
      description="Thông tin hiển thị ở trang Liên hệ và chân trang của website công khai. Trường để trống sẽ không hiển thị."
    />
    <vs-query-state [query]="query">
      <ng-template>
        @if (query.data()?.contact; as contact) {
          <vs-site-contact-form [contact]="contact" />
        }
      </ng-template>
    </vs-query-state>
  `,
})
export class SiteContactPage {
  protected readonly query = injectQuery(() => ({ method: PublicCatalogService.method.getSiteContact, input: {} }))
}
