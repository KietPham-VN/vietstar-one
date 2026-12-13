import type { JSX } from 'react'
import { useQuery } from '@connectrpc/connect-query'
import { Link, useParams } from '@tanstack/react-router'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { PageHeader } from '@vietstar/ui'
import { ArrowLeft } from 'lucide-react'
import { QueryState } from '../../../components/states'
import { RoleForm } from './role-form'

function BackToRoles() {
  return (
    <div className="mb-3">
      <Link to="/admin/roles" className="inline-flex items-center gap-1.5 text-label-md text-muted hover:text-foreground">
        <ArrowLeft aria-hidden className="size-3.5" />
        Danh sách vai trò
      </Link>
    </div>
  )
}

export function RoleCreatePage(): JSX.Element {
  return (
    <>
      <BackToRoles />
      <PageHeader title="Thêm vai trò" description="Nhóm các quyền để gán cho người dùng." />
      <RoleForm />
    </>
  )
}

export function RoleEditPage(): JSX.Element {
  const { roleId } = useParams({ from: '/_app/admin/roles/$roleId' })
  const roleQuery = useQuery(RoleService.method.getRole, { roleId })
  const role = roleQuery.data?.role
  return (
    <>
      <BackToRoles />
      <QueryState query={roleQuery}>{role && <RoleForm key={role.id} role={role} />}</QueryState>
      {!role && roleQuery.isPending && <PageHeader title="Vai trò" />}
    </>
  )
}
