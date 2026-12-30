import { NgTemplateOutlet } from '@angular/common'
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Router } from '@angular/router'
import { Code } from '@connectrpc/connect'
import { ContactedFilter, type Lead, LeadErasureReason, LeadService, ZaloStatus } from '@vietstar/api-client/catalog/leads'
import { NzMessageService } from 'ng-zorro-antd/message'
import { NzTableModule } from 'ng-zorro-antd/table'
import { injectCursorPages } from '../../../core/query/cursor-pages'
import { injectMutation } from '../../../core/query/query'
import { definedOnly, optionalEnum } from '../../../core/routing/search-params'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { ConfirmDialog, ConfirmTarget } from '../../../shared/ui/confirm-dialog'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { DateTime } from '../../../shared/ui/form-field'
import { ListStatus } from '../../../shared/ui/list-status'
import { MoreFilters } from '../../../shared/ui/more-filters'
import { injectNarrowerThan } from '../../../shared/ui/narrow'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { ZALO_CHOICES } from './lead-labels'
import { LEAD_COLUMNS, LeadsLoading } from './leads-loading'
import { LeadContact, LeadDetails, type LeadMark, LeadNote, LeadPhone, LeadZalo, sourceLabel } from './lead-row'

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
    NzTableModule,
    ConfirmDialog,
    CursorFooter,
    DateTime,
    ErrorAlert,
    LeadContact,
    LeadDetails,
    LeadNote,
    LeadPhone,
    LeadZalo,
    LeadsLoading,
    ListStatus,
    MoreFilters,
    PageHeader,
    QueryState,
    EmptyState,
  ],
  template: `
    <vs-page-header
      title="Khách để lại số"
      description="Bấm số điện thoại để mở Zalo, sau đó cập nhật kết quả tìm kiếm và tình trạng liên hệ."
    />
    <div class="mb-3 space-y-2 rounded-md border border-border bg-surface p-3" role="search" aria-label="Lọc yêu cầu">
      <div class="flex flex-wrap items-end gap-3">
        <vs-more-filters [count]="(zaloFilter() ? 1 : 0) + (contactedFilter() ? 1 : 0)">
          <div class="space-y-1">
            <label for="leads-zalo" class="block text-label-md text-muted">Zalo</label>
            <select
              id="leads-zalo"
              class="vs-native-select w-full sm:w-48"
              [ngModel]="zaloFilter() ?? ''"
              (ngModelChange)="apply({ zalo: $event })"
            >
              <option value="">Tất cả</option>
              @for (choice of zaloChoices; track choice.code) {
                <option [value]="choice.code">{{ choice.label }}</option>
              }
            </select>
          </div>
          <div class="space-y-1">
            <label for="leads-contacted" class="block text-label-md text-muted">Liên hệ</label>
            <select
              id="leads-contacted"
              class="vs-native-select w-full sm:w-48"
              [ngModel]="contactedFilter() ?? ''"
              (ngModelChange)="apply({ contacted: $event })"
            >
              <option value="">Tất cả</option>
              <option value="no">Chưa liên hệ</option>
              <option value="yes">Đã liên hệ</option>
            </select>
          </div>
        </vs-more-filters>
      </div>
      <vs-list-status
        [count]="pages.page() ? rows().length + ' yêu cầu trên trang này' : ''"
        [filtered]="filtered()"
        (cleared)="apply({ zalo: '', contacted: '' })"
      />
    </div>
    <p role="status" class="sr-only">{{ readable() ? progress() : '' }}</p>
    @for (failure of readable() ? failures() : []; track failure.lead.id) {
      <div class="mb-3 space-y-1">
        <p class="text-label-lg text-foreground">Chưa lưu được thông tin của {{ failure.lead.name }}</p>
        <vs-error-alert [error]="failure.error" [overrides]="overrides" />
      </div>
    }
    <vs-query-state [query]="pages" [loading]="placeholder" loadingLabel="Đang tải yêu cầu của khách…">
      <ng-template>
        <div class="overflow-hidden rounded-md border border-border bg-surface">
          @if (narrow()) {
            <ul aria-label="Khách để lại số">
              @for (lead of rows(); track lead.id) {
                <li class="space-y-2 border-b border-border p-4 last:border-b-0" [attr.aria-busy]="busy().has(lead.id)">
                  <div>
                    <div class="text-label-lg break-words text-foreground">{{ lead.name }}</div>
                    <vs-lead-phone [lead]="lead" />
                  </div>
                  <vs-lead-note [lead]="lead" />
                  <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <vs-lead-zalo [lead]="lead" [disabled]="busy().has(lead.id)" (mark)="mark($event)" />
                    <vs-lead-contact [lead]="lead" [disabled]="busy().has(lead.id)" (mark)="mark($event)" />
                  </div>
                  <p class="text-body-sm text-muted">Gửi lúc <vs-date-time [value]="lead.createdAt" /> · {{ source(lead.source) }}</p>
                  <vs-lead-details [lead]="lead" [disabled]="busy().has(lead.id)" (erase)="startErase($event)" />
                </li>
              } @empty {
                <li><ng-container [ngTemplateOutlet]="empty" /></li>
              }
            </ul>
          } @else {
            <nz-table
              #table
              [nzData]="rows()"
              [nzFrontPagination]="false"
              [nzShowPagination]="false"
              [nzNoResult]="empty"
              nzTableLayout="fixed"
              nzSize="middle"
            >
              <caption class="sr-only">
                Khách để lại số
              </caption>
              <thead>
                <tr>
                  @for (column of columns; track column.title) {
                    <th [class]="column.width">{{ column.title }}</th>
                  }
                </tr>
              </thead>
              <tbody>
                @for (lead of table.data; track lead.id) {
                  <tr [attr.aria-busy]="busy().has(lead.id)">
                    <td>
                      <vs-date-time [value]="lead.createdAt" />
                      <div class="text-body-sm text-muted">{{ source(lead.source) }}</div>
                    </td>
                    <td class="text-label-lg break-words text-foreground">{{ lead.name }}</td>
                    <td><vs-lead-phone [lead]="lead" /></td>
                    <td><vs-lead-note [lead]="lead" /></td>
                    <td><vs-lead-zalo [lead]="lead" [disabled]="busy().has(lead.id)" (mark)="mark($event)" /></td>
                    <td><vs-lead-contact [lead]="lead" [disabled]="busy().has(lead.id)" (mark)="mark($event)" /></td>
                    <td><vs-lead-details [lead]="lead" [disabled]="busy().has(lead.id)" (erase)="startErase($event)" /></td>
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
    <ng-template #placeholder><vs-leads-loading [narrow]="narrow()" /></ng-template>
    <vs-confirm-dialog
      [open]="erasing.isOpen() && readable()"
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
  readonly zalo = input<string>()
  readonly contacted = input<string>()
  protected readonly zaloFilter = computed(() => optionalEnum(ZALO_LIST, this.zalo()))
  protected readonly contactedFilter = computed(() => optionalEnum(CONTACTED_LIST, this.contacted()))
  protected readonly filtered = computed(() => Boolean(this.zaloFilter() || this.contactedFilter()))
  protected readonly pageSize = signal(25)
  protected readonly zaloChoices = ZALO_CHOICES
  protected readonly reasons = REASONS
  protected readonly columns = LEAD_COLUMNS
  protected readonly source = sourceLabel
  protected readonly overrides: Partial<Record<Code, string>> = {
    [Code.NotFound]: 'Thông tin này đã bị xóa hoặc đã hết thời hạn lưu.',
  }

  protected readonly update = injectMutation(LeadService.method.updateLead)
  protected readonly erase = injectMutation(LeadService.method.eraseLead)
  protected readonly erasing = new ConfirmTarget<Lead>()
  protected readonly reason = signal<LeadErasureReason>(LeadErasureReason.CUSTOMER_REQUEST)
  /** The leads being saved or erased: one change at a time for each, while the others stay usable. */
  protected readonly busy = signal<ReadonlySet<string>>(new Set())
  /** The last change of each lead that failed, until the next attempt on it, or the next change once it left the list. */
  protected readonly failures = signal<readonly { lead: Lead; error: unknown }[]>([])
  /** The list is there: refused or signed out, no message or dialog names a customer either. */
  protected readonly readable = computed(() => this.pages.page() !== undefined)
  /** The latest news of a save, announced. */
  protected readonly progress = signal('')
  /** The field used last, which gets the focus back once its save ends. */
  private lastField: Element | null = null
  /** Below Tailwind's `xl`, where the columns no longer fit beside the navigation. */
  protected readonly narrow = injectNarrowerThan('xl')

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
  private readonly erased = signal<ReadonlySet<string>>(new Set())
  protected readonly rows = computed(() => {
    const updated = this.updated()
    const erased = this.erased()
    return (this.pages.page()?.leads ?? [])
      .filter((lead) => !erased.has(lead.id))
      .map((lead) => {
        const latest = updated.get(lead.id)
        return latest && latest.version > lead.version ? latest : lead
      })
  })

  protected apply(change: { zalo?: string; contacted?: string }): void {
    const zalo = 'zalo' in change ? optionalEnum(ZALO_LIST, change.zalo) : this.zaloFilter()
    const contacted = 'contacted' in change ? optionalEnum(CONTACTED_LIST, change.contacted) : this.contactedFilter()
    this.failures.set([])
    void this.router.navigate(['/admin/leads'], { queryParams: definedOnly({ zalo, contacted }) })
  }

  protected async mark({ lead, zalo, contacted }: LeadMark): Promise<void> {
    if (this.busy().has(lead.id)) return
    const field = document.activeElement
    this.lastField = field
    this.start(lead)
    this.progress.set(`Đang lưu thông tin của ${lead.name}…`)
    try {
      const { lead: latest } = await this.update.mutate({ id: lead.id, expectedVersion: lead.version, zalo, contacted })
      if (latest) this.updated.update((current) => new Map(current).set(latest.id, latest))
      this.progress.set(`Đã lưu thông tin của ${lead.name}.`)
    } catch (error) {
      // The alert says so; the list reloads to show the current state.
      this.progress.set('')
      this.failures.update((failures) => [...failures, { lead, error }])
    } finally {
      this.finish(lead)
      // The field was disabled while saving, which drops the focus.
      setTimeout(() => {
        if (this.lastField === field && document.activeElement === document.body && field instanceof HTMLElement) field.focus()
      })
      this.pages.refetch()
    }
  }

  private start(lead: Lead): void {
    this.busy.update((busy) => new Set(busy).add(lead.id))
    const listed = new Set(this.rows().map(({ id }) => id))
    this.failures.update((failures) => failures.filter((failure) => failure.lead.id !== lead.id && listed.has(failure.lead.id)))
  }

  private finish(lead: Lead): void {
    this.busy.update((busy) => new Set([...busy].filter((id) => id !== lead.id)))
  }

  protected startErase(lead: Lead): void {
    this.reason.set(LeadErasureReason.CUSTOMER_REQUEST)
    this.erasing.open(lead)
  }

  protected async confirmErase(): Promise<void> {
    const target = this.erasing.target()
    // The version shown now: a colleague may have changed the lead since the dialog opened.
    const lead = this.rows().find(({ id }) => id === target?.id) ?? target
    if (!lead || this.busy().has(lead.id)) return
    this.start(lead)
    try {
      await this.erase.mutate({ id: lead.id, expectedVersion: lead.version, reason: this.reason() })
    } catch {
      // The dialog says why; the next try sends the version the list then shows.
      this.pages.refetch()
      return
    } finally {
      this.finish(lead)
    }
    this.erased.update((erased) => new Set(erased).add(lead.id))
    this.erasing.close()
    this.erase.reset()
    this.notify.success('Đã xóa thông tin khách.')
    this.pages.refetch()
  }
}
