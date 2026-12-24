import { GrantSource, ScopeKind, UserStatus } from '@vietstar/api-client/identity'

// Vietnamese labels for protobuf enum values.

export function userStatusLabel(status: UserStatus) {
  switch (status) {
    case UserStatus.PENDING_ACTIVATION:
      return 'Chờ kích hoạt' as const
    case UserStatus.ACTIVE:
      return 'Đang hoạt động' as const
    case UserStatus.DISABLED:
      return 'Đã vô hiệu hóa' as const
    default:
      return 'Không xác định' as const
  }
}

export function scopeKindLabel(kind: ScopeKind) {
  switch (kind) {
    case ScopeKind.GLOBAL:
      return 'Toàn hệ thống' as const
    case ScopeKind.BRANCH:
      return 'Chi nhánh' as const
    case ScopeKind.WAREHOUSE:
      return 'Kho' as const
    case ScopeKind.RESOURCE:
      return 'Tài nguyên' as const
    default:
      return 'Không xác định' as const
  }
}

export function grantSourceLabel(source: GrantSource) {
  switch (source) {
    case GrantSource.ROLE:
      return 'Vai trò' as const
    case GrantSource.DIRECT:
      return 'Cấp trực tiếp' as const
    default:
      return 'Không xác định' as const
  }
}

/**
 * The name shown for a role. The server names the built-in system role `Administrator` (role names are unique, case
 * ignored, so no custom role can take that name); the staff interface shows it in Vietnamese. Other names are the
 * names staff gave their roles and show as they are.
 */
export function roleNameLabel(name: string): string {
  return name === 'Administrator' ? 'Quản trị viên' : name
}

/** The built-in role's description, in Vietnamese as its name is; other descriptions are what staff wrote. */
export function roleDescriptionLabel(role: { readonly name: string; readonly description: string }): string {
  return role.name === 'Administrator' ? 'Vai trò có sẵn, luôn giữ mọi quyền trên toàn hệ thống.' : role.description
}

/** The users list status filter codes in the address bar. */
export const USER_STATUS_FILTER_KEYS = ['pending', 'active', 'disabled'] as const
export type UserStatusFilter = (typeof USER_STATUS_FILTER_KEYS)[number]

/** The users list status filter codes, mapped to the protobuf enum. */
export const USER_STATUS_FILTERS = {
  pending: UserStatus.PENDING_ACTIVATION,
  active: UserStatus.ACTIVE,
  disabled: UserStatus.DISABLED,
} as const satisfies Record<UserStatusFilter, UserStatus>

/** NG-ZORRO tag colour (themed from the design tokens) of a user status. */
export function userStatusColor(status: UserStatus): 'success' | 'warning' | 'error' | 'default' {
  switch (status) {
    case UserStatus.ACTIVE:
      return 'success'
    case UserStatus.PENDING_ACTIVATION:
      return 'warning'
    case UserStatus.DISABLED:
      return 'error'
    default:
      return 'default'
  }
}
