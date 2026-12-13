import { useQueryClient } from '@tanstack/react-query'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { UserService } from '@vietstar/api-client/identity/users'
import { invalidateServices } from '../../../../lib/invalidate'

/** Refreshes everything that a change to a user's access can affect. */
export function useRefreshAccess() {
  const queryClient = useQueryClient()
  return () => invalidateServices(queryClient, UserService, RoleService, PermissionService, AuthService)
}
