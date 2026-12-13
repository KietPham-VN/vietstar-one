import type { Role } from '@vietstar/api-client/identity/roles'
import { Alert, Badge, Button, PageHeader } from '@vietstar/ui'
import { Lock, Trash2 } from 'lucide-react'

/** An existing role's title, system or custom badge, delete action and the system-role notice. */
export function RoleHeader({ role, onDelete }: { role: Role; onDelete?: () => void }) {
  return (
    <>
      <PageHeader
        title={role.name}
        meta={
          role.system ? (
            <Badge tone="info">
              <Lock aria-hidden className="size-3" />
              Vai trò hệ thống
            </Badge>
          ) : (
            <Badge>Tùy chỉnh</Badge>
          )
        }
        description={role.description || undefined}
        actions={
          onDelete && (
            <Button variant="destructive-outline" onClick={onDelete}>
              <Trash2 aria-hidden />
              Xóa
            </Button>
          )
        }
      />
      {role.system && (
        <Alert tone="info" title="Vai trò hệ thống">
          Đây là vai trò hệ thống do máy chủ quản lý, không thể chỉnh sửa hoặc xóa.
        </Alert>
      )}
    </>
  )
}
