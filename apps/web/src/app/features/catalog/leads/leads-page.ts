import { BreakpointObserver } from '@angular/cdk/layout'
import { NgTemplateOutlet } from '@angular/common'
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import { FormsModule } from '@angular/forms'
import { Router } from '@angular/router'
import { Code } from '@connectrpc/connect'
import { ContactedFilter, type Lead, LeadErasureReason, LeadService, ZaloStatus } from '@vietstar/api-client/catalog/leads'
import { NzMessageService } from 'ng-zorro-antd/message'
import { NzSelectModule } from 'ng-zorro-antd/select'
import { NzTableModule } from 'ng-zorro-antd/table'
import { map } from 'rxjs'
import { injectCursorPages, injectMutation } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { definedOnly, optionalEnum } from '../../../core/routing/search-params'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { ConfirmDialog, ConfirmTarget } from '../../../shared/ui/confirm-dialog'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { DateTime } from '../../../shared/ui/form-field'
import { ListStatus } from '../../../shared/ui/list-status'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { ZALO_CHOICES } from './lead-labels'
import { LeadContact, LeadCustomer, LeadDetails, type LeadMark, LeadNote, LeadZalo, sourceLabel } from './lead-row'

const ZALO_LIST = ZALO_CHOICES.map((choice) => choice.code)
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

/**
 * The contact requests visitors leave on the website. Staff open the number in Zalo (a new tab), record whether an
 * account was found and whether they contacted the visitor, and erase a request on the visitor's demand. Requests
 * past their retention are never listed: the server hides them and the worker deletes them.
 */
@Component({
  selector: 'vs-leads-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    FormsModule,
    NzSelectModule,
    NzTableModule,
    ConfirmDialog,
    CursorFooter,
    DateTime,
    ErrorAlert,
    LeadContact,
    LeadCustomer,
    LeadDetails,
    LeadNote,
    LeadZalo,
    ListStatus,
    PageHeader,
    QueryState,
    EmptyState,
  ],
  template: `
    <vs-page-header
      title="Khách để lại số"
      description="Yêu cầu liên hệ gửi từ website. Mở Zalo để kiểm tra số, rồi ghi lại kết quả và việc đã gọi lại."
    />
    <div class="mb-3 space-y-2 rounded-md border border-border bg-surface p-3" role="search" aria-label="Lọc yêu cầu">
      <div class="flex flex-wrap items-end gap-3">
        <div class="space-y-1">
          <label for="leads-zalo" class="block text-label-md text-muted">Zalo</label>
          <nz-select nzId="leads-zalo" class="w-48" [ngModel]="zaloFilter() ?? ''" (ngModelChange)="apply({ zalo: $event })">
            <nz-option nzValue="" nzLabel="Tất cả" />
            @for (choice of zaloChoices; track choice.code) {
              <nz-option [nzValue]="choice.code" [nzLabel]="choice.label" />
            }
          </nz-select>
        </div>
        <div class="space-y-1">
          <label for="leads-contacted" class="block text-label-md text-muted">Liên hệ</label>
          <nz-select nzId="leads-contacted" class="w-48" [ngModel]="contactedFilter() ?? ''" (ngModelChange)="apply({ contacted: $event })">
            <nz-option nzValue="" nzLabel="Tất cả" />
            <nz-option nzValue="no" nzLabel="Chưa liên hệ" />
            <nz-option nzValue="yes" nzLabel="Đã liên hệ" />
          </nz-select>
        </div>
      </div>
      <vs-list-status
        [count]="pages.page() ? rows().length + ' yêu cầu trên trang này' : ''"
        [filtered]="filtered()"
        (cleared)="apply({ zalo: '', contacted: '' })"
      />
    </div>
    <p role="status" class="sr-only">{{ busy() ? 'Đang lưu…' : saved() }}</p>
    @if (update.error()) {
      <vs-error-alert class="mb-3" [error]="update.error()" [overrides]="overrides" />
    }
    <vs-query-state [query]="pages" [skeleton]="{ columns: 7 }">
      <ng-template>
        <div class="overflow-hidden rounded-md border border-border bg-surface">
          @if (narrow()) {
            <ul aria-label="Khách để lại số">
              @for (lead of rows(); track lead.id) {
                <li class="space-y-2 border-b border-border p-4 last:border-b-0" [attr.aria-busy]="busy() === lead.id">
                  <vs-lead-customer [lead]="lead" />
                  <vs-lead-note [lead]="lead" />
                  <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <vs-lead-zalo [lead]="lead" [disabled]="busy() !== null" (mark)="mark($event)" />
                    <vs-lead-contact [lead]="lead" [disabled]="busy() !== null" (mark)="mark($event)" />
                  </div>
                  <p class="text-body-sm text-muted">Gửi lúc <vs-date-time [value]="lead.createdAt" /> · {{ source(lead.source) }}</p>
                  <vs-lead-details [lead]="lead" [disabled]="busy() !== null" (erase)="startErase($event)" />
                </li>
              } @empty {
                <li><ng-container [ngTemplateOutlet]="empty" /></li>
              }
            </ul>
          } @else {
            <nz-table #table [nzData]="rows()" [nzFrontPagination]="false" [nzShowPagination]="false" [nzNoResult]="empty" nzSize="middle">
              <caption class="sr-only">
                Khách để lại số
              </caption>
              <thead>
                <tr>
                  <th>Gửi lúc</th>
                  <th>Khách</th>
                  <th>Nhu cầu</th>
                  <th>Zalo</th>
                  <th>Liên hệ</th>
                  <th>Thông tin thêm</th>
                </tr>
              </thead>
              <tbody>
                @for (lead of table.data; track lead.id) {
                  <tr [attr.aria-busy]="busy() === lead.id">
                    <td>
                      <vs-date-time [value]="lead.createdAt" />
                      <div class="text-body-sm text-muted">{{ source(lead.source) }}</div>
                    </td>
                    <td><vs-lead-customer [lead]="lead" /></td>
                    <td class="max-w-xs min-w-52"><vs-lead-note [lead]="lead" /></td>
                    <td><vs-lead-zalo [lead]="lead" [disabled]="busy() !== null" (mark)="mark($event)" /></td>
                    <td><vs-lead-contact [lead]="lead" [disabled]="busy() !== null" (mark)="mark($event)" /></td>
                    <td><vs-lead-details [lead]="lead" [disabled]="busy() !== null" (erase)="startErase($event)" /></td>
                  </tr>
                }
              </tbody>
            </nz-table>
          }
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
  readonly zalo = input<string>()
  readonly contacted = input<string>()
  protected readonly zaloFilter = computed(() => optionalEnum(ZALO_LIST, this.zalo()))
  protected readonly contactedFilter = computed(() => optionalEnum(CONTACTED_LIST, this.contacted()))
  protected readonly filtered = computed(() => Boolean(this.zaloFilter() || this.contactedFilter()))
  protected readonly pageSize = signal(25)
  protected readonly zaloChoices = ZALO_CHOICES
  protected readonly reasons = REASONS
  protected readonly source = sourceLabel
  protected readonly overrides: Partial<Record<Code, string>> = {
    [Code.NotFound]: 'Thông tin này đã bị xóa hoặc đã hết thời hạn lưu.',
  }

  protected readonly update = injectMutation(LeadService.method.updateLead)
  protected readonly erase = injectMutation(LeadService.method.eraseLead)
  protected readonly erasing = new ConfirmTarget<Lead>()
  protected readonly reason = signal<LeadErasureReason>(LeadErasureReason.CUSTOMER_REQUEST)
  /** The lead being saved: one update at a time. */
  protected readonly busy = signal<string | null>(null)
  protected readonly saved = signal('')
  /** Below Tailwind's `xl`, where the columns no longer fit beside the navigation. */
  protected readonly narrow = toSignal(
    inject(BreakpointObserver)
      .observe('(max-width: 1279.98px)')
      .pipe(map((state) => state.matches)),
    { initialValue: false },
  )

  protected readonly pages = injectCursorPages(() => ({
    method: LeadService.method.listLeads,
    input: (pageToken) => {
      const zalo = this.zaloFilter()
      const contacted = this.contactedFilter()
      return {
        pageSize: this.pageSize(),
        pageToken,
        zalo: ZALO_CHOICES.find((choice) => choice.code === zalo)?.value ?? ZaloStatus.UNSPECIFIED,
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

  protected apply(change: { zalo?: string; contacted?: string }): void {
    const zalo = 'zalo' in change ? optionalEnum(ZALO_LIST, change.zalo) : this.zaloFilter()
    const contacted = 'contacted' in change ? optionalEnum(CONTACTED_LIST, change.contacted) : this.contactedFilter()
    void this.router.navigate(['/admin/leads'], { queryParams: definedOnly({ zalo, contacted }) })
  }

  protected async mark({ lead, zalo, contacted }: LeadMark): Promise<void> {
    if (this.busy() !== null) return
    const field = document.activeElement
    this.saved.set('')
    this.busy.set(lead.id)
    try {
      const { lead: latest } = await this.update.mutate({ id: lead.id, expectedVersion: lead.version, zalo, contacted })
      this.saved.set(`Đã lưu thông tin của ${lead.name}.`)
      if (latest) this.updated.update((current) => new Map(current).set(latest.id, latest))
    } catch {
      // Shown by the error alert; the list reloads to show the current state.
    } finally {
      this.busy.set(null)
      // The field was disabled while saving, which drops the focus.
      setTimeout(() => {
        if (document.activeElement === document.body && field instanceof HTMLElement) field.focus()
      })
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
