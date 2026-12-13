import type { JSX } from 'react'
import { useQuery } from '@connectrpc/connect-query'
import { Link } from '@tanstack/react-router'
import { type Role, RoleService } from '@vietstar/api-client/identity/roles'
import {
  type AppColumns,
  Badge,
  buttonClasses,
  createAppColumnHelper,
  DataTable,
  EmptyState,
  FilterToolbar,
  PageHeader,
  SearchInput,
} from '@vietstar/ui'
import { ChevronRight, Lock, Plus } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useCan } from '../../../auth/current-user-context'
import { QueryState } from '../../../components/states'
import { P } from '../../../lib/permissions'

const helper = createAppColumnHelper<Role>()
const NO_ROLES: Role[] = []

export function RolesListPage(): JSX.Element {
  const can = useCan()
  const roles = useQuery(RoleService.method.listRoles, {})
  const [filter, setFilter] = useState('')
  const all = roles.data?.roles ?? NO_ROLES
  const needle = filter.trim().toLowerCase()
  const rows = needle ? all.filter((r) => `${r.name} ${r.description}`.toLowerCase().includes(needle)) : all

  const columns: AppColumns<Role> = useMemo(
    () =>
      helper.columns([
        helper.accessor('name', {
          header: () => 'Tên',
          cell: (info) => (
            <div className="min-w-0">
              <Link
                to="/admin/roles/$roleId"
                params={{ roleId: info.row.original.id }}
                className="text-label-lg text-foreground hover:text-primary hover:underline"
              >
                {info.getValue()}
              </Link>
              {info.row.original.description && (
                <p className="max-w-xl truncate text-body-sm text-muted">{info.row.original.description}</p>
              )}
            </div>
          ),
        }),
        helper.display({
          id: 'permissions',
          header: () => 'Số quyền',
          meta: { numeric: true },
          cell: (info) => info.row.original.permissionCodes.length,
        }),
        helper.display({
          id: 'type',
          header: () => 'Loại',
          cell: (info) =>
            info.row.original.system ? (
              <Badge tone="info">
                <Lock aria-hidden className="size-3" />
                Vai trò hệ thống
              </Badge>
            ) : (
              <Badge>Tùy chỉnh</Badge>
            ),
        }),
        helper.display({
          id: 'open',
          header: () => <span className="sr-only">Thao tác</span>,
          meta: { className: 'w-10 text-right' },
          cell: () => <ChevronRight aria-hidden className="ml-auto size-4 text-faint" />,
        }),
      ]),
    [],
  )

  return (
    <>
      <PageHeader
        title="Vai trò"
        description="Nhóm các quyền để gán cho người dùng."
        actions={
          can(P.rolesCreate) && (
            <Link to="/admin/roles/new" className={buttonClasses('primary')}>
              <Plus aria-hidden />
              Thêm vai trò
            </Link>
          )
        }
      />
      <FilterToolbar summary={roles.data ? `${rows.length}/${all.length}` : undefined}>
        <SearchInput id="roles-filter" label="Tìm kiếm" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </FilterToolbar>
      <QueryState query={roles} skeleton={{ columns: 3 }}>
        <DataTable
          label="Vai trò"
          columns={columns}
          data={rows}
          getRowId={(row) => row.id}
          empty={<EmptyState title="Chưa có vai trò nào." />}
        />
      </QueryState>
    </>
  )
}
