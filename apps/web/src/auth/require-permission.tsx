import type { ReactNode } from 'react'
import { PermissionDeniedState } from '../components/states'
import type { PermissionCode } from '../lib/permissions'
import { useCan } from './current-user-context'

/** Renders the permission-denied state instead of children when the permission is missing. */
export function RequirePermission({ code, children }: { code: PermissionCode; children: ReactNode }) {
  const can = useCan()
  return can(code) ? <>{children}</> : <PermissionDeniedState />
}
