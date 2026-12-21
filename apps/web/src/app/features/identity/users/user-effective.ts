import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { LucideCircleCheck, LucideCircleSlash } from '@lucide/angular'
import { type EffectivePermission, ScopeKind } from '@vietstar/api-client/identity'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { compareCodeUnits } from '../../../core/format/text'
import { permissionLabel } from '../../../core/identity/permissions'
import { injectQuery } from '../../../core/query/query'
import { Expiry } from '../../../shared/ui/form-field'
import { Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EffectivePermissionsTable, ScopeLabel, SourceBadge } from '../shared/access'
import { injectPermissionCatalog } from '../shared/access-lookups'

/** A single-permission check against the server's effective permission set. */
@Component({
  selector: 'vs-permission-inspector',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, LucideCircleCheck, LucideCircleSlash, NzTagModule, Expiry, Panel, ScopeLabel, SourceBadge],
  template: `
    <vs-panel title="Kiểm tra một quyền" description="Kết quả tính từ quyền hiệu lực do máy chủ trả về, với phạm vi toàn hệ thống.">
      <div class="space-y-4 p-4">
        <div class="space-y-1.5">
          <label for="inspect-code" class="block text-label-lg text-foreground">Quyền cần kiểm tra</label>
          <select id="inspect-code" class="vs-native-select w-full" [ngModel]="code()" (ngModelChange)="code.set($event)">
            <option value="">Chọn quyền…</option>
            @for (c of codes(); track c) {
              <option [value]="c">{{ permissionLabel(c) }}</option>
            }
          </select>
        </div>
        @if (code()) {
          <div aria-live="polite" class="space-y-3 rounded-sm border border-border p-3">
            <div class="flex items-center justify-between gap-2">
              <span class="text-label-lg text-foreground">{{ permissionLabel(code()) }}</span>
              @if (allowed()) {
                <nz-tag nzColor="success"><svg lucideCircleCheck class="inline size-3.5" aria-hidden="true"></svg> Cho phép</nz-tag>
              } @else {
                <nz-tag nzColor="error"><svg lucideCircleSlash class="inline size-3.5" aria-hidden="true"></svg> Từ chối</nz-tag>
              }
            </div>
            @if (matches().length > 0) {
              <div class="space-y-2">
                <p class="text-label-sm text-muted uppercase">Được cấp qua</p>
                <ul class="space-y-2">
                  @for (p of matches(); track $index) {
                    <li class="flex flex-wrap items-center gap-2 text-body-sm">
                      <vs-source-badge [source]="p.source" [name]="p.sourceName" />
                      <vs-scope-label [scope]="p.scope" />
                      <span class="text-muted">Hết hạn: <vs-expiry [value]="p.expiresAt" /></span>
                    </li>
                  }
                </ul>
              </div>
            }
          </div>
        }
      </div>
    </vs-panel>
  `,
})
export class PermissionInspector {
  readonly permissions = input.required<readonly EffectivePermission[]>()
  protected readonly catalog = injectPermissionCatalog()
  protected readonly code = signal('')
  protected readonly permissionLabel = permissionLabel
  protected readonly codes = computed(() => {
    const catalog = this.catalog.data()
    return catalog ? catalog.permissions.map((p) => p.code) : [...new Set(this.permissions().map((p) => p.code))].toSorted(compareCodeUnits)
  })
  protected readonly matches = computed(() => this.permissions().filter((p) => p.code === this.code()))
  protected readonly allowed = computed(() => this.matches().some((p) => p.scope?.kind === ScopeKind.GLOBAL))
}

/** PBAC inspection: the server's effective permission set plus a single-permission check. */
@Component({
  selector: 'vs-user-effective',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, NzInputModule, Panel, QueryState, EffectivePermissionsTable, PermissionInspector],
  host: { class: 'grid items-start gap-4 lg:grid-cols-[1fr_360px]' },
  template: `
    <vs-panel title="Quyền hiệu lực" description="Tổng hợp quyền từ các vai trò và quyền cấp trực tiếp còn hiệu lực.">
      <div vsActions class="w-64">
        <label for="effective-filter" class="sr-only">Lọc theo tên quyền</label>
        <input
          nz-input
          id="effective-filter"
          type="search"
          placeholder="Lọc theo tên quyền"
          [ngModel]="filter()"
          (ngModelChange)="filter.set($event)"
        />
      </div>
      <vs-query-state [query]="effective" [compact]="true" [skeleton]="{ columns: 4 }">
        <ng-template>
          <vs-effective-permissions-table
            [permissions]="filtered()"
            [emptyText]="needle() ? 'Không có quyền nào khớp bộ lọc.' : 'Người dùng chưa có quyền nào.'"
          />
        </ng-template>
      </vs-query-state>
    </vs-panel>
    @if (effective.data()) {
      <vs-permission-inspector [permissions]="permissions()" />
    }
  `,
})
export class UserEffective {
  readonly userId = input.required<string>()
  protected readonly effective = injectQuery(() => ({
    method: PermissionService.method.getEffectivePermissions,
    input: { userId: this.userId() },
  }))
  protected readonly filter = signal('')
  protected readonly needle = computed(() => this.filter().trim().toLowerCase())
  protected readonly permissions = computed(() => this.effective.data()?.permissions ?? [])
  protected readonly filtered = computed(() => {
    const needle = this.needle()
    return needle
      ? this.permissions().filter((p) => permissionLabel(p.code).toLowerCase().includes(needle) || p.code.toLowerCase().includes(needle))
      : this.permissions()
  })
}
