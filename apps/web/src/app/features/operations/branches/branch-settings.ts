import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core'
import { form, FormField, submit, validate } from '@angular/forms/signals'
import { Code } from '@connectrpc/connect'
import { type Branch, BranchService } from '@vietstar/api-client/operations/branches'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzMessageService } from 'ng-zorro-antd/message'
import { connectCode } from '../../../core/errors'
import { signalFormBaseline } from '../../../core/forms/edit-baseline'
import { fingerprintOf, IdempotencyKey } from '../../../core/forms/idempotency'
import { askBeforeLeaving } from '../../../core/forms/unsaved-changes'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { ChangedElsewhereAlert, ErrorAlert } from '../../../shared/ui/alerts'
import { ConfirmDialog } from '../../../shared/ui/confirm-dialog'
import { injectFocusMistake } from '../../../shared/ui/focus-mistake'
import { describedBy, FormFieldFrame, shownError } from '../../../shared/ui/form-field'
import { Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { invalid, textError } from '../shared/validation'

const valuesOf = ({ name, address }: Branch) => ({ name, address })

/**
 * A branch's name, address and status, for an Owner or administrator (`operations.branches.manage` at Global;
 * US-POS-001, 003). The code never changes. A branch is deactivated, never deleted: its history stays readable, and it
 * can be reactivated. Every change is audited with its values before and after.
 */
@Component({
  selector: 'vs-branch-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormField, NzButtonModule, NzInputModule, ChangedElsewhereAlert, ErrorAlert, ConfirmDialog, FormFieldFrame, Panel, QueryState],
  host: { class: 'grid items-start gap-4 lg:grid-cols-[1fr_360px]' },
  template: `
    <vs-panel title="Thông tin chi nhánh" description="Mã chi nhánh không đổi được. Thay đổi được ghi vào nhật ký vận hành.">
      <form novalidate (submit)="$event.preventDefault(); save()">
        <div class="space-y-4 p-4">
          <vs-changed-elsewhere-alert [baseline]="baseline" />
          @if (update.error()) {
            <vs-error-alert [error]="update.error()" />
          }
          <div class="grid gap-4 sm:grid-cols-2">
            <vs-form-field label="Tên chi nhánh" for="branch-edit-name" [required]="true" [error]="errors.name()">
              <input
                nz-input
                id="branch-edit-name"
                autocomplete="off"
                [formField]="model.name"
                [attr.aria-invalid]="!!errors.name()"
                [attr.aria-describedby]="describedBy('branch-edit-name', errors.name())"
              />
            </vs-form-field>
            <vs-form-field label="Địa chỉ" for="branch-edit-address" [required]="true" [error]="errors.address()" class="sm:col-span-2">
              <input
                nz-input
                id="branch-edit-address"
                autocomplete="off"
                [formField]="model.address"
                [attr.aria-invalid]="!!errors.address()"
                [attr.aria-describedby]="describedBy('branch-edit-address', errors.address())"
              />
            </vs-form-field>
          </div>
        </div>
        <div class="flex justify-end border-t border-border bg-surface-subtle px-4 py-3">
          <button nz-button nzType="primary" type="submit" [disabled]="!dirty()" [nzLoading]="model().submitting()">Lưu thay đổi</button>
        </div>
      </form>
    </vs-panel>
    <vs-panel title="Trạng thái hoạt động">
      <div class="space-y-3 p-4">
        @if (branch().active) {
          <p class="text-body-md text-muted">
            Ngừng hoạt động thì chi nhánh không nhận ca, đơn, nhập kho mới và không được phân quyền mới. Dữ liệu cũ vẫn xem được.
          </p>
          <vs-query-state [query]="activity" [currentOnly]="true" [skeleton]="{ columns: 1, rows: 2 }">
            <ng-template>
              <div class="space-y-3">
                @if (blockers().length > 0) {
                  <div class="space-y-1 rounded-sm border border-border bg-surface-subtle p-3" data-testid="branch-blockers">
                    <p class="text-label-lg">Chưa ngừng hoạt động được:</p>
                    <ul class="list-disc pl-5 text-body-sm">
                      @for (blocker of blockers(); track blocker) {
                        <li>{{ blocker }}</li>
                      }
                    </ul>
                  </div>
                }
                <button nz-button nzDanger type="button" [disabled]="blockers().length > 0" (click)="confirming.set('deactivate')">
                  Ngừng hoạt động
                </button>
              </div>
            </ng-template>
          </vs-query-state>
        } @else {
          <p class="text-body-md text-muted">Chi nhánh đang ngừng hoạt động. Kích hoạt lại để nhận ca, đơn và nhập kho mới.</p>
          <button nz-button type="button" (click)="confirming.set('reactivate')">Kích hoạt lại</button>
        }
      </div>
    </vs-panel>
    @if (confirming(); as action) {
      <vs-confirm-dialog
        [open]="true"
        [title]="
          action === 'deactivate' ? 'Ngừng hoạt động chi nhánh ' + branch().code + '?' : 'Kích hoạt lại chi nhánh ' + branch().code + '?'
        "
        [description]="
          action === 'deactivate'
            ? 'Chi nhánh sẽ không nhận ca, đơn và nhập kho mới. Dữ liệu cũ vẫn giữ nguyên và có thể kích hoạt lại sau.'
            : 'Chi nhánh sẽ nhận ca, đơn và nhập kho mới trở lại.'
        "
        [confirmLabel]="action === 'deactivate' ? 'Ngừng hoạt động' : 'Kích hoạt lại'"
        [destructive]="action === 'deactivate'"
        [pending]="status[action].isPending()"
        [error]="status[action].error()"
        (confirm)="apply(action)"
        (closed)="confirming.set(null); status[action].reset()"
      />
    }
  `,
})
export class BranchSettings {
  readonly branch = input.required<Branch>()
  private readonly queryClient = inject(QueryClient)
  private readonly notify = inject(NzMessageService)
  private readonly keys = { update: new IdempotencyKey(), deactivate: new IdempotencyKey(), reactivate: new IdempotencyKey() }
  protected readonly describedBy = describedBy
  protected readonly update = injectMutation(BranchService.method.updateBranch)
  protected readonly status = {
    deactivate: injectMutation(BranchService.method.deactivateBranch),
    reactivate: injectMutation(BranchService.method.reactivateBranch),
  }
  protected readonly confirming = signal<'deactivate' | 'reactivate' | null>(null)
  protected readonly activity = injectQuery(() => {
    const branch = this.branch()
    return branch.active ? { method: BranchService.method.getBranchActivity, input: { branchId: branch.id } } : null
  })
  /** What keeps the branch open (BR-POS-009), in the words of AC-US-POS-003-02 and 003-03. */
  protected readonly blockers = computed(() => {
    const activity = this.activity.data()
    if (!activity) return []
    return [
      ...(activity.openShift ? ['Chi nhánh đang có ca mở.'] : []),
      ...(activity.unfinishedOrders > 0 ? [`Còn ${activity.unfinishedOrders} đơn chưa thanh toán hoặc chưa giao xong.`] : []),
    ]
  })

  private readonly values = signal({ name: '', address: '' })
  protected readonly model = form(this.values, (path) => {
    validate(path.name, ({ value }) => invalid(textError(value(), 100)))
    validate(path.address, ({ value }) => invalid(textError(value(), 300)))
  })
  protected readonly baseline = signalFormBaseline(this.values, this.model)
  private readonly focusMistake = injectFocusMistake()
  protected readonly errors = {
    name: () => shownError(this.model.name()),
    address: () => shownError(this.model.address()),
  }
  protected readonly dirty = computed(() => {
    const value = this.values()
    const branch = this.branch()
    return value.name.trim() !== branch.name || value.address.trim() !== branch.address
  })

  constructor() {
    askBeforeLeaving(this.baseline.dirty)
    effect(() => {
      const branch = this.branch()
      untracked(() => {
        this.baseline.sync(valuesOf(branch), branch.version)
      })
    })
  }

  protected save(): void {
    void submit(this.model, async () => {
      const value = this.values()
      const input = {
        branchId: this.branch().id,
        name: value.name.trim(),
        address: value.address.trim(),
        expectedVersion: this.baseline.version(),
      }
      try {
        const { branch } = await this.keys.update.run(fingerprintOf(input), (idempotencyKey) =>
          this.update.mutate({ ...input, idempotencyKey }),
        )
        if (branch) this.baseline.saved(valuesOf(branch), branch.version, value)
      } catch {
        return undefined
      }
      this.queryClient.invalidate(BranchService)
      this.notify.success('Đã lưu thông tin chi nhánh.')
      return undefined
    }).then(this.focusMistake)
  }

  protected async apply(action: 'deactivate' | 'reactivate'): Promise<void> {
    const input = { branchId: this.branch().id, expectedVersion: this.branch().version }
    const mutation = this.status[action]
    try {
      await this.keys[action].run(fingerprintOf(input), async (idempotencyKey) => {
        await mutation.mutate({ ...input, idempotencyKey })
      })
    } catch (error) {
      // A change that raced the check (a shift opened meanwhile) shows the blockers again.
      if (connectCode(error) === Code.FailedPrecondition) this.activity.refetch()
      return
    }
    this.confirming.set(null)
    mutation.reset()
    this.queryClient.invalidate(BranchService)
    this.notify.success(action === 'deactivate' ? 'Đã ngừng hoạt động chi nhánh.' : 'Đã kích hoạt lại chi nhánh.')
  }
}
