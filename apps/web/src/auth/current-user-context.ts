import type { EffectivePermission, User } from '@vietstar/api-client/identity'
import { createContext, useContext } from 'react'
import { hasGlobalPermission, type PermissionCode } from '../lib/permissions'

export interface CurrentUser {
  user: User
  permissions: readonly EffectivePermission[]
}

export const CurrentUserContext = createContext<CurrentUser | null>(null)

export function useCurrentUser(): CurrentUser {
  const value = useContext(CurrentUserContext)
  if (!value) throw new Error('useCurrentUser must be used inside the authenticated shell')
  return value
}

/** UX-only permission check against the current user's effective permissions. */
export function useCan(): (code: PermissionCode) => boolean {
  const { permissions } = useCurrentUser()
  return (code) => hasGlobalPermission(permissions, code)
}
