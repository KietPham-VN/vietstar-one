import { UserStatus } from '@vietstar/api-client/identity'
import type { UserStatusFilter } from './search'

/** The users list status filter codes, mapped to the protobuf enum. */
export const USER_STATUS_FILTERS = {
  pending: UserStatus.PENDING_ACTIVATION,
  active: UserStatus.ACTIVE,
  disabled: UserStatus.DISABLED,
} as const satisfies Record<UserStatusFilter, UserStatus>
