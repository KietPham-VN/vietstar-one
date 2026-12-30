import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core'
import { form, FormField, submit, validate } from '@angular/forms/signals'
import { Code } from '@connectrpc/connect'
import { type Branch, BranchService, type Table } from '@vietstar/api-client/operations/branches'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzMessageService } from 'ng-zorro-antd/message'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { connectCode } from '../../../core/errors'
import { fingerprintOf, IdempotencyKey } from '../../../core/forms/idempotency'
import { TakenValue } from '../../../core/forms/taken-value'
import { askBeforeLeavingEntry } from '../../../core/forms/unsaved-changes'
import { P } from '../../../core/identity/permissions'
import { injectCursorPages } from '../../../core/query/cursor-pages'
import { injectMutation } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { CurrentUser } from '../../../core/session/current-user'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { ConfirmDialog } from '../../../shared/ui/confirm-dialog'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { Dialog } from '../../../shared/ui/dialog'
import { injectFocusMistake } from '../../../shared/ui/focus-mistake'
import { BesideFields } from '../../../shared/ui/beside-fields'
import { describedBy, FormFieldFrame, shownError } from '../../../shared/ui/form-field'
import { Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { TableScroll } from '../../../shared/ui/table-scroll'
import { invalid, textError } from '../shared/validation'

/** A table code: 1 to 10 characters, unique among the branch's tables (US-POS-038). */
const CODE_LENGTH = 10

/** The answers a table change can get, in the words of the screen. */
const OVERRIDES = {
  [Code.AlreadyExists]: 'Chi nhánh đã có bàn với mã này.',
  // The list is asked for again, but may not have arrived (or may fail): no claim that it reloaded.
  [Code.Aborted]: 'Bàn vừa được thay đổi ở nơi khác. Hãy kiểm tra danh sách bàn khi đã tải lại rồi làm lại.',
}

/**
 * The tables of a branch (ListTables; US-POS-038), for anyone who may read the branch. With `operations.tables.manage`
 * at the branch a manager adds tables, changes their codes and deactivates or reactivates them; a table is never
 * deleted, and each change is audited.
 */
@Component({
  selector: 'vs-branch-tables',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormField,
    NzButtonModule,
    NzInputModule,
    NzTableModule,
    NzTagModule,
    BesideFields,
    ErrorAlert,
    ConfirmDialog,
    CursorFooter,
    Dialog,
    FormFieldFrame,
    Panel,
    QueryState,
    EmptyState,
    TableScroll,
  ],
  template: `
    <vs-panel title="Bàn" description="Mã bàn không trùng trong chi nhánh. Bàn không xóa được: ngừng sử dụng khi không còn dùng.">
      @if (canManage()) {
        <form novalidate class="flex flex-wrap items-start gap-2 border-b border-border p-4" (submit)="$event.preventDefault(); add()">
          <vs-form-field class="w-48" label="Mã bàn mới" for="table-code" [required]="true" [error]="codeError()">
            <input
              nz-input
              id="table-code"
              autocomplete="off"
              [formField]="addModel.code"
              [attr.aria-invalid]="!!codeError()"
              [attr.aria-describedby]="describedBy('table-code', codeError())"
            />
          </vs-form-field>
          <vs-beside-fields>
            <button nz-button nzType="primary" type="submit" [nzLoading]="addModel().submitting()">Thêm bàn</button>
          </vs-beside-fields>
          @if (create.error()) {
            <vs-error-alert class="basis-full" [error]="create.error()" [overrides]="overrides" />
          }
        </form>
      }
      @if (status.error() && !confirming()) {
        <vs-error-alert class="block px-4 pt-3" [error]="status.error()" [overrides]="overrides" />
      }
      @if (update.error() && !renaming()) {
        <vs-error-alert class="block px-4 pt-3" [error]="update.error()" [overrides]="overrides" />
      }
      <vs-query-state [query]="pages" [skeleton]="{ columns: 3 }">
        <ng-template>
          <vs-table-scroll>
            <nz-table #table [nzData]="rows()" [nzFrontPagination]="false" [nzShowPagination]="false" [nzNoResult]="empty" nzSize="middle">
              <caption class="sr-only">
                Bàn của chi nhánh
              </caption>
              <thead>
                <tr>
                  <th>Mã bàn</th>
                  <th>Trạng thái</th>
                  @if (canManage()) {
                    <th class="text-right">Thao tác</th>
                  }
                </tr>
              </thead>
              <tbody>
                @for (row of table.data; track row.id) {
                  <tr>
                    <td class="font-mono text-mono-sm">{{ row.code }}</td>
                    <td>
                      <nz-tag [nzColor]="row.active ? 'success' : 'default'">{{ row.active ? 'Đang dùng' : 'Ngừng sử dụng' }}</nz-tag>
                    </td>
                    @if (canManage()) {
                      <td class="text-right">
                        <div class="flex justify-end gap-2">
                          <button
                            nz-button
                            nzSize="small"
                            type="button"
                            [attr.aria-label]="'Đổi mã bàn ' + row.code"
                            [disabled]="stale()"
                            (click)="openRename(row)"
                          >
                            Đổi mã
                          </button>
                          <button
                            nz-button
                            nzSize="small"
                            type="button"
                            [nzDanger]="row.active"
                            [attr.aria-label]="(row.active ? 'Ngừng sử dụng bàn ' : 'Dùng lại bàn ') + row.code"
                            [disabled]="stale()"
                            (click)="status.reset(); confirming.set(row)"
                          >
                            {{ row.active ? 'Ngừng sử dụng' : 'Dùng lại' }}
                          </button>
                        </div>
                      </td>
                    }
                  </tr>
                }
              </tbody>
            </nz-table>
          </vs-table-scroll>
          <vs-cursor-footer [pages]="pages" [rowCount]="rows().length" [pageSize]="pageSize()" (pageSizeChange)="pageSize.set($event)" />
          <ng-template #empty>
            <vs-empty-state title="Chi nhánh chưa có bàn" [description]="canManage() ? 'Thêm bàn bằng mã bàn, ví dụ B1.' : ''" />
          </ng-template>
        </ng-template>
      </vs-query-state>
    </vs-panel>

    <vs-dialog
      #renameDialog
      [open]="renaming() !== null"
      [title]="'Đổi mã bàn ' + (renaming()?.code ?? '')"
      description="Mã mới không được trùng với bàn khác của chi nhánh."
      [busy]="renameModel().submitting()"
      (closed)="renaming.set(null)"
    >
      <form id="table-rename-form" novalidate class="space-y-4" (submit)="$event.preventDefault(); rename()">
        @if (update.error()) {
          <vs-error-alert [error]="update.error()" [overrides]="overrides" />
        }
        <!-- Locked while saving: the dialog closes on success, over anything typed meanwhile. -->
        <fieldset [disabled]="renameModel().submitting()">
          <vs-form-field label="Mã bàn" for="table-rename-code" [required]="true" [error]="renameError()">
            <input
              nz-input
              id="table-rename-code"
              autocomplete="off"
              [formField]="renameModel.code"
              [attr.aria-invalid]="!!renameError()"
              [attr.aria-describedby]="describedBy('table-rename-code', renameError())"
            />
          </vs-form-field>
        </fieldset>
      </form>
      <ng-container vsDialogActions>
        <button nz-button type="button" (click)="renameDialog.close()">Hủy</button>
        <button nz-button nzType="primary" type="submit" form="table-rename-form" [nzLoading]="renameModel().submitting()">
          Lưu mã bàn
        </button>
      </ng-container>
    </vs-dialog>

    @if (confirming(); as row) {
      <vs-confirm-dialog
        [open]="true"
        [title]="(row.active ? 'Ngừng sử dụng bàn ' : 'Dùng lại bàn ') + row.code + '?'"
        [description]="row.active ? 'Bàn vẫn được giữ lại và có thể dùng lại sau.' : 'Bàn sẽ được dùng lại tại chi nhánh.'"
        [confirmLabel]="row.active ? 'Ngừng sử dụng' : 'Dùng lại'"
        [destructive]="row.active"
        [pending]="status.isPending()"
        [error]="status.error()"
        [overrides]="overrides"
        (confirm)="setActive(row)"
        (closed)="confirming.set(null)"
      />
    }
  `,
})
export class BranchTables {
  readonly branch = input.required<Branch>()
  private readonly queryClient = inject(QueryClient)
  private readonly currentUser = inject(CurrentUser)
  private readonly notify = inject(NzMessageService)
  private readonly keys = { create: new IdempotencyKey(), update: new IdempotencyKey(), status: new IdempotencyKey() }
  protected readonly describedBy = describedBy
  protected readonly overrides = OVERRIDES

  protected readonly pageSize = signal(25)
  /** The branch's tables by code, a page at a time (keyset, on the server). */
  protected readonly pages = injectCursorPages(() => ({
    method: BranchService.method.listTables,
    input: (pageToken) => ({ branchId: this.branch().id, pageSize: this.pageSize(), pageToken }),
    nextPageToken: (page) => page.nextPageToken,
  }))
  protected readonly rows = computed(() => this.pages.page()?.tables ?? [])
  /**
   * True from a conflict until the tables have loaded again: the rows shown hold the versions the conflict refused,
   * so their changes stay closed until the reloaded rows replace them. Only a new first page clears it (a reload
   * replaces every page at once); moving between pages already loaded shows the same refused rows.
   */
  /** The first page as an object: a computed, so loading a further page (a new array, the same first page) is no change. */
  private readonly firstPage = computed(() => this.pages.pages()[0])
  protected readonly stale = linkedSignal({ source: this.firstPage, computation: () => false })
  protected readonly canManage = computed(() => this.currentUser.canAt(P.tablesManage, this.branch().id))
  protected readonly create = injectMutation(BranchService.method.createTable)
  protected readonly update = injectMutation(BranchService.method.updateTable)
  protected readonly status = injectMutation(BranchService.method.setTableActive)
  protected readonly renaming = signal<Table | null>(null)
  protected readonly confirming = signal<Table | null>(null)

  private readonly addValues = signal({ code: '' })
  protected readonly addModel = form(this.addValues, (path) => {
    validate(path.code, ({ value }) => invalid(textError(value(), CODE_LENGTH)))
  })
  private readonly focusMistake = injectFocusMistake()
  private readonly codeTaken = new TakenValue(() => this.addValues().code, OVERRIDES[Code.AlreadyExists])
  protected readonly codeError = () => shownError(this.addModel.code()) ?? this.codeTaken.error()

  private readonly renameValues = signal({ code: '' })
  protected readonly renameModel = form(this.renameValues, (path) => {
    validate(path.code, ({ value }) => invalid(textError(value(), CODE_LENGTH)))
  })
  protected readonly renameError = () => shownError(this.renameModel.code())

  constructor() {
    askBeforeLeavingEntry(this.addValues)
  }

  protected add(): void {
    void submit(this.addModel, async () => {
      const { code } = this.addValues()
      const input = { branchId: this.branch().id, code: code.trim() }
      const sent = await this.send(this.keys.create, input, (key) => this.create.mutate({ ...input, idempotencyKey: key }))
      this.codeTaken.settle(this.create, code)
      if (sent !== 'done') return undefined
      // Text typed while the table was added stays: only the code just added is cleared.
      if (this.addValues().code.trim() === input.code) this.addModel().reset({ code: '' })
      this.notify.success(`Đã thêm bàn ${input.code}.`)
      return undefined
    }).then(this.focusMistake)
  }

  protected openRename(table: Table): void {
    this.update.reset()
    this.renameModel().reset({ code: table.code })
    this.renaming.set(table)
  }

  protected rename(): void {
    const table = this.renaming()
    if (!table) return
    void submit(this.renameModel, async () => {
      const input = { tableId: table.id, code: this.renameValues().code.trim(), expectedVersion: table.version }
      const sent = await this.send(this.keys.update, input, (key) => this.update.mutate({ ...input, idempotencyKey: key }))
      if (sent === 'conflict') this.renaming.set(null)
      if (sent !== 'done') return undefined
      this.renaming.set(null)
      this.notify.success(`Đã đổi mã bàn thành ${input.code}.`)
      return undefined
    })
  }

  protected async setActive(table: Table): Promise<void> {
    const input = { tableId: table.id, active: !table.active, expectedVersion: table.version }
    const sent = await this.send(this.keys.status, input, (key) => this.status.mutate({ ...input, idempotencyKey: key }))
    if (sent === 'conflict') this.confirming.set(null)
    if (sent !== 'done') return
    this.confirming.set(null)
    this.notify.success(input.active ? `Đã dùng lại bàn ${table.code}.` : `Đã ngừng sử dụng bàn ${table.code}.`)
  }

  /**
   * Sends a change with its idempotency key and reloads the tables. A refused change keeps its error on screen. A
   * conflict (changed elsewhere) also reloads, and its caller closes the dialog holding the old version: the change is
   * made again from the reloaded row, after the user has seen it.
   */
  private async send(
    key: IdempotencyKey,
    input: object,
    mutate: (idempotencyKey: string) => Promise<unknown>,
  ): Promise<'done' | 'refused' | 'conflict'> {
    try {
      await key.run(fingerprintOf(input), mutate)
    } catch (error) {
      if (connectCode(error) !== Code.Aborted) return 'refused'
      this.stale.set(true)
      this.queryClient.invalidate(BranchService)
      return 'conflict'
    }
    this.queryClient.invalidate(BranchService)
    return 'done'
  }
}
