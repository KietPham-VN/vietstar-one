import { GrantSource, ScopeKind, UserStatus } from '@vietstar/api-client/identity'

// Translation keys for protobuf enum values.

export function statusKey(status: UserStatus) {
  switch (status) {
    case UserStatus.PENDING_ACTIVATION:
      return 'status.pending' as const
    case UserStatus.ACTIVE:
      return 'status.active' as const
    case UserStatus.DISABLED:
      return 'status.disabled' as const
    default:
      return 'status.unspecified' as const
  }
}

export function scopeKindKey(kind: ScopeKind) {
  switch (kind) {
    case ScopeKind.GLOBAL:
      return 'scope.global' as const
    case ScopeKind.BRANCH:
      return 'scope.branch' as const
    case ScopeKind.WAREHOUSE:
      return 'scope.warehouse' as const
    case ScopeKind.RESOURCE:
      return 'scope.resource' as const
    default:
      return 'scope.unspecified' as const
  }
}

export function sourceKey(source: GrantSource) {
  switch (source) {
    case GrantSource.ROLE:
      return 'source.role' as const
    case GrantSource.DIRECT:
      return 'source.direct' as const
    default:
      return 'source.unspecified' as const
  }
}
