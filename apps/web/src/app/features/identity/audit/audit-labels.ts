import { permissionLabel } from '../../../core/identity/permissions'
import { roleNameLabel } from '../../../core/identity/labels'
import type { AuditActionGroup, AuditOptions } from '../../../shared/ui/audit-filters'

/**
 * Words for the identity audit trail. The server lists the records whose resource type starts with `identity.`
 * (ListAuditRecords); the actions are the ones the identity handlers append. An action or type this screen does not
 * know yet shows as "khác": the screen never shows a recorded code or an identifier.
 */
const IDENTITY_ACTION_GROUPS: readonly AuditActionGroup[] = [
  {
    label: 'Đăng nhập và phiên',
    actions: [
      { action: 'identity.login.succeeded', label: 'Đăng nhập thành công' },
      { action: 'identity.login.failed', label: 'Đăng nhập thất bại' },
      { action: 'identity.session.logged_out', label: 'Đăng xuất' },
      { action: 'identity.sessions.logged_out_all', label: 'Đăng xuất mọi phiên' },
      { action: 'identity.session.revoked', label: 'Thu hồi phiên đăng nhập' },
      { action: 'identity.sessions.revoked', label: 'Thu hồi mọi phiên của người dùng' },
    ],
  },
  {
    label: 'Người dùng',
    actions: [
      { action: 'identity.user.created', label: 'Tạo người dùng' },
      { action: 'identity.user.updated', label: 'Sửa người dùng' },
      { action: 'identity.user.activated', label: 'Kích hoạt tài khoản' },
      { action: 'identity.user.enabled', label: 'Kích hoạt lại tài khoản' },
      { action: 'identity.user.disabled', label: 'Vô hiệu hóa tài khoản' },
    ],
  },
  {
    label: 'Vai trò và quyền',
    actions: [
      { action: 'identity.role.created', label: 'Tạo vai trò' },
      { action: 'identity.role.updated', label: 'Sửa vai trò' },
      { action: 'identity.role.deleted', label: 'Xóa vai trò' },
      { action: 'identity.role.assigned', label: 'Gán vai trò' },
      { action: 'identity.role.unassigned', label: 'Gỡ vai trò' },
      { action: 'identity.permission.granted', label: 'Cấp quyền trực tiếp' },
      { action: 'identity.permission.revoked', label: 'Thu hồi quyền trực tiếp' },
      { action: 'identity.catalog.synchronized', label: 'Đồng bộ danh mục quyền' },
    ],
  },
  {
    label: 'Quản trị hệ thống',
    actions: [
      { action: 'identity.admin.bootstrapped', label: 'Tạo quản trị viên đầu tiên' },
      { action: 'identity.admin.recovered', label: 'Khôi phục quản trị viên' },
    ],
  },
]

const ACTION_LABELS: ReadonlyMap<string, string> = new Map(
  IDENTITY_ACTION_GROUPS.flatMap((group) => group.actions.map((entry) => [entry.action, entry.label] as const)),
)

const RESOURCE_TYPE_LABELS: ReadonlyMap<string, string> = new Map([
  ['identity.user', 'Người dùng'],
  ['identity.session', 'Phiên đăng nhập'],
  ['identity.role', 'Vai trò'],
  ['identity.role_assignment', 'Gán vai trò'],
  ['identity.permission_grant', 'Quyền cấp trực tiếp'],
])

/** An audit action in words, or `undefined` for one this screen does not know. */
export function auditActionLabel(action: string): string | undefined {
  return ACTION_LABELS.get(action)
}

/** What the audit screen filters by. */
export const IDENTITY_AUDIT: AuditOptions = {
  groups: IDENTITY_ACTION_GROUPS,
  types: [...RESOURCE_TYPE_LABELS].map(([type, label]) => ({ type, label })),
}

/** An audited resource type in words, or `undefined` for one this screen does not know. */
export function auditResourceTypeLabel(type: string): string | undefined {
  return RESOURCE_TYPE_LABELS.get(type)
}

/** What a record is about, as the server names it now (`resourceName`, `resourceDetail`). */
interface AuditedResource {
  readonly resourceType: string
  readonly resourceName: string
  readonly resourceDetail: string
}

/**
 * The audited resource in words: the user, the role, whose session, or which role or permission was given to whom.
 * A resource the server no longer finds says so instead of showing its identifier.
 */
export function auditResourceName(record: AuditedResource): string {
  const name = record.resourceName
  switch (record.resourceType) {
    case 'identity.user':
      return name || 'Người dùng không còn tồn tại'
    case 'identity.role':
      return name ? roleNameLabel(name) : 'Vai trò không còn tồn tại'
    case 'identity.session':
      return name ? `Phiên của ${name}` : 'Phiên đã bị dọn khỏi hệ thống'
    case 'identity.role_assignment':
      return given(record.resourceDetail && roleNameLabel(record.resourceDetail), name, 'Lần gán vai trò không còn tồn tại')
    case 'identity.permission_grant':
      return given(grantedPermission(record.resourceDetail), name, 'Lần cấp quyền không còn tồn tại')
    default:
      return name
  }
}

/** A granted permission in words; a code that left the catalogue has no name, and is never shown as recorded. */
function grantedPermission(code: string): string {
  const label = permissionLabel(code)
  return label === code && code ? 'Quyền không còn trong danh mục' : label
}

function given(what: string, receiver: string, missing: string): string {
  if (!what && !receiver) return missing
  return [what, receiver && `cho ${receiver}`].filter(Boolean).join(' ')
}
