import { permissionLabel } from '../../../core/identity/permissions'
import { roleNameLabel } from '../../../core/identity/labels'
import { auditOptions } from '../../../shared/ui/audit-filters'

/**
 * Words for the identity audit trail. The server lists the records whose resource type starts with `identity.`
 * (ListAuditRecords); the actions are the ones the identity handlers append. An action or type this screen does not
 * know yet shows as "khác": the screen never shows a recorded code or an identifier.
 */
const ACTION_LABELS: ReadonlyMap<string, string> = new Map([
  ['identity.login.succeeded', 'Đăng nhập thành công'],
  ['identity.login.failed', 'Đăng nhập thất bại'],
  ['identity.session.logged_out', 'Đăng xuất'],
  ['identity.sessions.logged_out_all', 'Đăng xuất mọi phiên'],
  ['identity.session.revoked', 'Thu hồi phiên đăng nhập'],
  ['identity.sessions.revoked', 'Thu hồi mọi phiên của người dùng'],
  ['identity.user.created', 'Tạo người dùng'],
  ['identity.user.updated', 'Sửa người dùng'],
  ['identity.user.activated', 'Kích hoạt tài khoản'],
  ['identity.user.enabled', 'Kích hoạt lại tài khoản'],
  ['identity.user.disabled', 'Vô hiệu hóa tài khoản'],
  ['identity.role.created', 'Tạo vai trò'],
  ['identity.role.updated', 'Sửa vai trò'],
  ['identity.role.deleted', 'Xóa vai trò'],
  ['identity.role.assigned', 'Gán vai trò'],
  ['identity.role.unassigned', 'Gỡ vai trò'],
  ['identity.permission.granted', 'Cấp quyền trực tiếp'],
  ['identity.permission.revoked', 'Thu hồi quyền trực tiếp'],
  ['identity.catalog.synchronized', 'Đồng bộ danh mục quyền'],
  ['identity.admin.bootstrapped', 'Tạo quản trị viên đầu tiên'],
  ['identity.admin.recovered', 'Khôi phục quản trị viên'],
])

const RESOURCE_TYPE_LABELS: ReadonlyMap<string, string> = new Map([
  ['identity.user', 'Người dùng'],
  ['identity.session', 'Phiên đăng nhập'],
  ['identity.role', 'Vai trò'],
  ['identity.role_assignment', 'Gán vai trò'],
  ['identity.permission_grant', 'Quyền cấp trực tiếp'],
])

/** What the filters offer. */
export const IDENTITY_AUDIT = auditOptions(ACTION_LABELS, RESOURCE_TYPE_LABELS, {
  'Đăng nhập và phiên': ['login', 'session', 'sessions'],
  'Người dùng': ['user'],
  'Vai trò và quyền': ['role', 'permission', 'catalog'],
  'Quản trị hệ thống': ['admin'],
})

/** An audit action in words, or `undefined` for one this screen does not know. */
export function auditActionLabel(action: string): string | undefined {
  return ACTION_LABELS.get(action)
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
