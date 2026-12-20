import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Router, RouterLink } from '@angular/router'
import { Code } from '@connectrpc/connect'
import { LucideExternalLink, LucideX } from '@lucide/angular'
import { LeadSource } from '@vietstar/api-client/catalog'
import { ContactedFilter, type Lead, LeadErasureReason, LeadService, ZaloStatus } from '@vietstar/api-client/catalog/leads'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzMessageService } from 'ng-zorro-antd/message'
import { NzSelectModule } from 'ng-zorro-antd/select'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { zaloHref } from '../../../core/catalog/catalog'
import { P } from '../../../core/identity/permissions'
import { injectCursorPages, injectMutation } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { definedOnly, optionalEnum } from '../../../core/routing/search-params'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { Can } from '../../../shared/ui/can'
import { ConfirmDialog, ConfirmTarget } from '../../../shared/ui/confirm-dialog'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { DateTime } from '../../../shared/ui/form-field'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'

const ZALO_LIST = ['unchecked', 'found', 'not_found'] as const
const ZALO_CODES: Record<(typeof ZALO_LIST)[number], ZaloStatus> = {
  unchecked: ZaloStatus.UNCHECKED,
  found: ZaloStatus.FOUND,
  not_found: ZaloStatus.NOT_FOUND,
}
const ZALO_FILTER_LABELS: Record<(typeof ZALO_LIST)[number], string> = {
  unchecked: 'Zalo: Chưa kiểm tra',
  found: 'Zalo: Tìm thấy',
  not_found: 'Zalo: Không tìm thấy',
}
const CONTACTED_LIST = ['no', 'yes'] as const
const CONTACTED_CODES: Record<(typeof CONTACTED_LIST)[number], ContactedFilter> = {
  no: ContactedFilter.NOT_CONTACTED,
  yes: ContactedFilter.CONTACTED,
}

export const REASONS: readonly { value: LeadErasureReason; label: string }[] = [
  { value: LeadErasureReason.CUSTOMER_REQUEST, label: 'Khách yêu cầu xóa' },
  { value: LeadErasureReason.CONSENT_WITHDRAWN, label: 'Khách rút lại đồng ý' },
  { value: LeadErasureReason.SPAM, label: 'Yêu cầu rác' },
  { value: LeadErasureReason.MISTAKE, label: 'Nhập nhầm' },
]

export function zaloLabel(status: ZaloStatus): string {
  if (status === ZaloStatus.FOUND) return 'Tìm thấy'
  if (status === ZaloStatus.NOT_FOUND) return 'Không tìm thấy'
  return 'Chưa kiểm tra'
}

export function sourceLabel(source: LeadSource): string {
  return source === LeadSource.HOME_PAGE ? 'Trang chủ' : 'Trang liên hệ'
}

/**
 * The contact requests visitors leave on the website. Staff open the number in Zalo (a new tab), record whether an
 * account was found and whether they contacted the visitor, and erase a request on the visitor's demand. Requests
 * past their retention are never listed: the server hides them and the worker deletes them.
 */
@Component({
  selector: 'vs-leads-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    LucideExternalLink,
    LucideX,
    NzButtonModule,
    NzSelectModule,
    NzTableModule,
    NzTagModule,
    Can,
    ConfirmDialog,
    CursorFooter,
    DateTime,
    ErrorAlert,
    PageHeader,
    QueryState,
    EmptyState,
  ],
  template: `
    <vs-page-header
      title="Khách để lại số"
      description="Yêu cầu liên hệ gửi từ website. Mở Zalo để kiểm tra số, rồi ghi lại kết quả và việc đã gọi lại."
    />
    <div class="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface p-2">
      <label for="leads-zalo" class="sr-only">Lọc theo Zalo</label>
      <nz-select nzId="leads-zalo" class="w-56" [ngModel]="zaloFilter() ?? ''" (ngModelChange)="apply({ zalo: $event })">
        <nz-option nzValue="" nzLabel="Zalo: Tất cả" />
        @for (code of zaloList; track code) {
          <nz-option [nzValue]="code" [nzLabel]="zaloFilterLabels[code]" />
        }
      </nz-select>
      <label for="leads-contacted" class="sr-only">Lọc theo liên hệ</label>
      <nz-select nzId="leads-contacted" class="w-52" [ngModel]="contactedFilter() ?? ''" (ngModelChange)="apply({ contacted: $event })">
        <nz-option nzValue="" nzLabel="Liên hệ: Tất cả" />
        <nz-option nzValue="no" nzLabel="Liên hệ: Chưa liên hệ" />
        <nz-option nzValue="yes" nzLabel="Liên hệ: Đã liên hệ" />
      </nz-select>
      @if (filtered()) {
        <a nz-button nzType="text" routerLink="/admin/leads"><svg lucideX class="size-4" aria-hidden="true"></svg>Xóa bộ lọc</a>
      }
    </div>
    @if (update.error()) {
      <vs-error-alert class="mb-3" [error]="update.error()" [overrides]="overrides" />
    }
    <vs-query-state [query]="pages" [skeleton]="{ columns: 7 }">
      <ng-template>
        <div class="overflow-hidden rounded-md border border-border bg-surface">
          <nz-table
            #table
            [nzData]="rows()"
            [nzFrontPagination]="false"
            [nzShowPagination]="false"
            [nzNoResult]="empty"
            [nzScroll]="{ x: '1100px' }"
            nzSize="middle"
          >
            <caption class="sr-only">
              Khách để lại số
            </caption>
            <thead>
              <tr>
                <th>Gửi lúc</th>
                <th>Khách</th>
                <th>Số điện thoại</th>
                <th>Nhu cầu</th>
                <th>Zalo</th>
                <th>Liên hệ</th>
                <th>Xóa tự động</th>
                <th *vsCan="P.leadsDelete"><span class="sr-only">Thao tác</span></th>
              </tr>
            </thead>
            <tbody>
              @for (lead of table.data; track lead.id) {
                <tr [attr.aria-busy]="busy() === lead.id">
                  <td>
                    <vs-date-time [value]="lead.createdAt" />
                    <div class="text-body-sm text-muted">{{ source(lead.source) }}</div>
                  </td>
                  <td class="text-label-lg text-foreground">{{ lead.name }}</td>
                  <td>
                    <div class="tabular-nums">{{ lead.phone }}</div>
                    <a
                      class="inline-flex items-center gap-1 text-body-sm text-primary hover:underline"
                      [href]="zaloLink(lead.phone)"
                      target="_blank"
                      rel="noopener noreferrer"
                      [attr.aria-label]="'Mở Zalo của ' + lead.name + ' (mở trong thẻ mới)'"
                      >Mở Zalo <svg lucideExternalLink class="size-3.5" aria-hidden="true"></svg
                    ></a>
                  </td>
                  <td class="max-w-xs">
                    @if (lead.note) {
                      <p class="line-clamp-3 text-body-md whitespace-pre-line" [title]="lead.note">{{ lead.note }}</p>
                    } @else {
                      <span class="text-muted">—</span>
                    }
                  </td>
                  <td>
                    <nz-tag [nzColor]="zaloColor(lead.zalo)">{{ zaloText(lead.zalo) }}</nz-tag>
                    <div *vsCan="P.leadsManage" class="mt-1 flex flex-wrap gap-x-2">
                      @for (choice of zaloChoices; track choice.value) {
                        <button
                          nz-button
                          nzType="link"
                          nzSize="small"
                          type="button"
                          [disabled]="busy() !== null"
                          [attr.aria-pressed]="lead.zalo === choice.value"
                          [attr.aria-label]="choice.label + ': ' + lead.name"
                          (click)="mark(lead, lead.zalo === choice.value ? unchecked : choice.value, lead.contactedAt !== undefined)"
                        >
                          {{ choice.label }}
                        </button>
                      }
                    </div>
                  </td>
                  <td>
                    @if (lead.contactedAt) {
                      <div>Đã liên hệ</div>
                      <div class="text-body-sm text-muted"><vs-date-time [value]="lead.contactedAt" /></div>
                    } @else {
                      <div class="text-muted">Chưa liên hệ</div>
                    }
                    <button
                      *vsCan="P.leadsManage"
                      nz-button
                      nzType="link"
                      nzSize="small"
                      type="button"
                      [disabled]="busy() !== null"
                      [attr.aria-label]="(lead.contactedAt ? 'Bỏ đánh dấu đã liên hệ: ' : 'Đánh dấu đã liên hệ: ') + lead.name"
                      (click)="mark(lead, lead.zalo, lead.contactedAt === undefined)"
                    >
                      {{ lead.contactedAt ? 'Bỏ đánh dấu' : 'Đánh dấu đã liên hệ' }}
                    </button>
                  </td>
                  <td><vs-date-time [value]="lead.expiresAt" /></td>
                  <td *vsCan="P.leadsDelete">
                    <button
                      nz-button
                      nzType="link"
                      nzDanger
                      nzSize="small"
                      type="button"
                      [disabled]="busy() !== null"
                      [attr.aria-label]="'Xóa thông tin của ' + lead.name"
                      (click)="startErase(lead)"
                    >
                      Xóa
                    </button>
                  </td>
                </tr>
              }
            </tbody>
          </nz-table>
          <ng-template #empty
            ><vs-empty-state [title]="filtered() ? 'Không có yêu cầu phù hợp với bộ lọc' : 'Chưa có khách nào để lại số'"
          /></ng-template>
          <vs-cursor-footer [pages]="pages" [rowCount]="rows().length" [pageSize]="pageSize()" (pageSizeChange)="pageSize.set($event)" />
        </div>
      </ng-template>
    </vs-query-state>
    <vs-confirm-dialog
      [open]="erasing.isOpen()"
      title="Xóa thông tin khách?"
      description="Tên, số điện thoại và nhu cầu sẽ bị xóa vĩnh viễn. Nhật ký chỉ ghi lại lý do, không ghi thông tin của khách."
      confirmLabel="Xóa"
      [destructive]="true"
      [pending]="erase.isPending()"
      [error]="erase.error()"
      [overrides]="overrides"
      (confirm)="confirmErase()"
      (closed)="erasing.close(); erase.reset()"
    >
      @if (erasing.target(); as lead) {
        <p class="text-body-md text-foreground">{{ lead.name }} · <span class="tabular-nums">{{ lead.phone }}</span></p>
        <div class="space-y-1.5 pt-2">
          <label for="lead-erase-reason" class="block text-label-lg text-foreground">Lý do</label>
          <select #reasonField id="lead-erase-reason" class="vs-native-select w-full" (change)="reason.set(+reasonField.value)">
            @for (option of reasons; track option.value) {
              <option [value]="option.value" [selected]="option.value === reason()">{{ option.label }}</option>
            }
          </select>
        </div>
      }
    </vs-confirm-dialog>
  `,
})
export class LeadsPage {
  private readonly router = inject(Router)
  private readonly notify = inject(NzMessageService)
  private readonly queryClient = inject(QueryClient)
  protected readonly P = P
  readonly zalo = input<string>()
  readonly contacted = input<string>()
  protected readonly zaloFilter = computed(() => optionalEnum(ZALO_LIST, this.zalo()))
  protected readonly contactedFilter = computed(() => optionalEnum(CONTACTED_LIST, this.contacted()))
  protected readonly filtered = computed(() => Boolean(this.zaloFilter() || this.contactedFilter()))
  protected readonly pageSize = signal(25)
  protected readonly zaloList = ZALO_LIST
  protected readonly zaloFilterLabels = ZALO_FILTER_LABELS
  protected readonly zaloChoices = [
    { value: ZaloStatus.FOUND, label: 'Có Zalo' },
    { value: ZaloStatus.NOT_FOUND, label: 'Không có Zalo' },
  ]
  protected readonly unchecked = ZaloStatus.UNCHECKED
  protected readonly reasons = REASONS
  protected readonly zaloText = zaloLabel
  protected readonly source = sourceLabel
  protected readonly zaloLink = zaloHref
  protected readonly overrides: Partial<Record<Code, string>> = {
    [Code.NotFound]: 'Thông tin này đã bị xóa hoặc đã hết thời hạn lưu.',
  }

  protected readonly update = injectMutation(LeadService.method.updateLead)
  protected readonly erase = injectMutation(LeadService.method.eraseLead)
  protected readonly erasing = new ConfirmTarget<Lead>()
  protected readonly reason = signal<LeadErasureReason>(LeadErasureReason.CUSTOMER_REQUEST)
  protected readonly busy = signal<string | null>(null)

  protected readonly pages = injectCursorPages(() => ({
    method: LeadService.method.listLeads,
    input: (pageToken) => {
      const zalo = this.zaloFilter()
      const contacted = this.contactedFilter()
      return {
        pageSize: this.pageSize(),
        pageToken,
        zalo: zalo ? ZALO_CODES[zalo] : ZaloStatus.UNSPECIFIED,
        contacted: contacted ? CONTACTED_CODES[contacted] : ContactedFilter.UNSPECIFIED,
      }
    },
    nextPageToken: (page) => page.nextPageToken,
  }))
  /**
   * Leads as the last update returned them, until the list reloads with that version or a newer one: the next action
   * on a row sends its current version, not the one the list showed before the reload.
   */
  private readonly updated = signal<ReadonlyMap<string, Lead>>(new Map())
  protected readonly rows = computed(() => {
    const updated = this.updated()
    return (this.pages.page()?.leads ?? []).map((lead) => {
      const latest = updated.get(lead.id)
      return latest && latest.version > lead.version ? latest : lead
    })
  })

  protected zaloColor(status: ZaloStatus): string {
    if (status === ZaloStatus.FOUND) return 'success'
    return status === ZaloStatus.NOT_FOUND ? 'warning' : 'default'
  }

  protected apply(change: { zalo?: string; contacted?: string }): void {
    const zalo = 'zalo' in change ? optionalEnum(ZALO_LIST, change.zalo) : this.zaloFilter()
    const contacted = 'contacted' in change ? optionalEnum(CONTACTED_LIST, change.contacted) : this.contactedFilter()
    void this.router.navigate(['/admin/leads'], { queryParams: definedOnly({ zalo, contacted }) })
  }

  protected async mark(lead: Lead, zalo: ZaloStatus, contacted: boolean): Promise<void> {
    this.busy.set(lead.id)
    try {
      const { lead: latest } = await this.update.mutate({ id: lead.id, expectedVersion: lead.version, zalo, contacted })
      if (latest) this.updated.update((current) => new Map(current).set(latest.id, latest))
    } catch {
      // Shown by the error alert; the list reloads to show the current state.
    } finally {
      this.busy.set(null)
      this.queryClient.invalidate(LeadService)
    }
  }

  protected startErase(lead: Lead): void {
    this.reason.set(LeadErasureReason.CUSTOMER_REQUEST)
    this.erasing.open(lead)
  }

  protected async confirmErase(): Promise<void> {
    const lead = this.erasing.target()
    if (!lead) return
    try {
      await this.erase.mutate({ id: lead.id, expectedVersion: lead.version, reason: this.reason() })
    } catch {
      return
    }
    this.erasing.close()
    this.erase.reset()
    this.notify.success('Đã xóa thông tin khách.')
    this.queryClient.invalidate(LeadService)
  }
}
