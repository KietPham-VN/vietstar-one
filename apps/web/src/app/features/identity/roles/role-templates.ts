import { P, type PermissionCode } from '../../../core/identity/permissions'

/**
 * The role templates of PBD-33 (implementation plan 06.2, section 7): starting points for an ordinary role, with the
 * minimum permissions of each job. A template only fills the role form; the administrator reviews it, saves it, then
 * assigns the role at Global (Owner) or at a branch (the others). Nothing is created until they save.
 */
export interface RoleTemplate {
  readonly id: string
  readonly name: string
  readonly description: string
  /** The codes of the template; `'operations'` means every operations code in the catalog. */
  readonly codes: readonly PermissionCode[] | 'operations'
}

export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  {
    id: 'owner',
    name: 'Chủ cửa hàng',
    description: 'Mọi quyền vận hành ở mọi chi nhánh. Gán với phạm vi toàn hệ thống.',
    codes: 'operations',
  },
  {
    id: 'branch-manager',
    name: 'Quản lý chi nhánh',
    description: 'Điều hành một chi nhánh: thực đơn chi nhánh, kho, bán hàng, ca, doanh thu và nhật ký vận hành. Gán theo chi nhánh.',
    codes: [
      P.branchesRead,
      P.menuRead,
      P.branchMenuManage,
      P.ingredientsRead,
      P.stockRead,
      P.stockReceive,
      P.ordersRead,
      P.ordersCreate,
      P.ordersPrepare,
      P.paymentsCollect,
      P.shiftsRead,
      P.shiftsOpen,
      P.reportsSales,
      P.operationsAuditRead,
    ],
  },
  {
    id: 'cashier',
    name: 'Thu ngân',
    description: 'Mở ca, tạo đơn và thu tiền tại quầy. Gán theo chi nhánh.',
    codes: [P.branchesRead, P.menuRead, P.shiftsRead, P.shiftsOpen, P.ordersRead, P.ordersCreate, P.paymentsCollect],
  },
  {
    id: 'barista',
    name: 'Pha chế',
    description: 'Xem đơn và pha chế, giao món. Gán theo chi nhánh.',
    codes: [P.branchesRead, P.ordersRead, P.ordersPrepare],
  },
  {
    id: 'inventory',
    name: 'Nhân viên kho',
    description: 'Xem nguyên liệu, tồn kho và ghi nhận nhập kho. Gán theo chi nhánh.',
    codes: [P.branchesRead, P.ingredientsRead, P.stockRead, P.stockReceive],
  },
]

/** The template's codes that the server's catalog lists (a code the catalog lacks is never sent). */
export function templateCodes(template: RoleTemplate, catalog: readonly string[]): string[] {
  const wanted = template.codes === 'operations' ? catalog.filter((code) => code.startsWith('operations.')) : template.codes
  return catalog.filter((code) => wanted.includes(code as PermissionCode))
}
