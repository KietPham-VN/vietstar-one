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
