import type { JSX } from 'react'
import { useInfiniteQuery } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { type User, UserStatus } from '@vietstar/api-client/identity'
import { UserService } from '@vietstar/api-client/identity/users'
import {
  type AppColumns,
  Avatar,
  Button,
  buttonClasses,
  Code,
  createAppColumnHelper,
  DataTable,
  EmptyState,
  FilterSelect,
  FilterToolbar,
  PageHeader,
  SearchInput,
} from '@vietstar/ui'
import { Plus, Search, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { CursorFooter } from '../../../components/cursor-footer'
import { useCan } from '../../../auth/current-user-context'
import { DateTime } from '../../../components/date-time'
import { StatusBadge } from '../../../components/identity-labels'
import { QueryState } from '../../../components/states'
import { userStatusLabel } from '../../../lib/labels'
import { useCursorPages } from '../../../lib/cursor-pages'
import { P } from '../../../lib/permissions'
import { USER_STATUS_FILTER_KEYS, type UserStatusFilter } from './search'
import { USER_STATUS_FILTERS } from './user-status-filters'

const helper = createAppColumnHelper<User>()
const PAGE_SIZES = [10, 25, 50] as const
const NO_USERS: User[] = []

export function UsersListPage(): JSX.Element {
  const can = useCan()
  const { q, status } = useSearch({ from: '/_app/admin/users' })
  const [pageSize, setPageSize] = useState<number>(25)

  return (
    <>
      <PageHeader
        title="Người dùng"
        description="Quản lý tài khoản nhân viên. Hệ thống không cho phép tự đăng ký."
        actions={
          can(P.usersCreate) && (
            <Link to="/admin/users/new" className={buttonClasses('primary')}>
              <Plus aria-hidden />
              Thêm người dùng
            </Link>
          )
        }
      />
      {/* Remount on filter or page-size change so pagination starts from the first page. */}
      <UsersTable key={`${q ?? ''}|${status ?? ''}|${pageSize}`} q={q} status={status} pageSize={pageSize} onPageSizeChange={setPageSize} />
    </>
  )
}

function UsersTable({
  q,
  status,
  pageSize,
  onPageSizeChange,
}: {
  q: string | undefined
  status: UserStatusFilter | undefined
  pageSize: number
  onPageSizeChange: (size: number) => void
}) {
  const users = useInfiniteQuery(
    UserService.method.listUsers,
    {
      pageSize,
      pageToken: '',
      search: q ?? '',
      status: status ? USER_STATUS_FILTERS[status] : UserStatus.UNSPECIFIED,
    },
    { pageParamKey: 'pageToken', getNextPageParam: (last) => last.nextPageToken || undefined },
  )
  const pages = useCursorPages(users)
  const rows = pages.page?.users ?? NO_USERS

  const columns: AppColumns<User> = useMemo(
    () =>
      helper.columns([
        helper.display({
          id: 'user',
          header: () => 'Người dùng',
          cell: (info) => {
            const user = info.row.original
            const name = user.displayName || user.username
            return (
              <div className="flex items-center gap-3">
                <Avatar name={name} />
                <div className="min-w-0">
                  <Link
                    to="/admin/users/$userId"
                    params={{ userId: user.id }}
                    className="block truncate text-label-lg text-foreground hover:text-primary hover:underline"
                  >
                    {name}
                  </Link>
                  <Code className="text-muted">{user.username}</Code>
                </div>
              </div>
            )
          },
        }),
        helper.accessor('email', { header: () => 'Email', cell: (info) => <span className="text-muted">{info.getValue()}</span> }),
        helper.display({ id: 'status', header: () => 'Trạng thái', cell: (info) => <StatusBadge status={info.row.original.status} /> }),
        helper.display({ id: 'created', header: () => 'Ngày tạo', cell: (info) => <DateTime value={info.row.original.createdAt} /> }),
        helper.display({
          id: 'updated',
          header: () => 'Cập nhật lần cuối',
          cell: (info) => <DateTime value={info.row.original.updatedAt} />,
        }),
      ]),
    [],
  )

  return (
    <>
      <UserFilters
        key={`${q ?? ''}|${status ?? ''}`}
        q={q ?? ''}
        status={status}
        summary={users.data ? `${rows.length} người dùng trên trang này` : undefined}
      />
      <QueryState query={users} skeleton={{ columns: 5 }}>
        <DataTable
          label="Người dùng"
          columns={columns}
          data={rows}
          getRowId={(row) => row.id}
          empty={<EmptyState title="Không tìm thấy người dùng nào." />}
          footer={
            <CursorFooter
              pages={pages}
              rowCount={rows.length}
              pageSize={pageSize}
              pageSizeOptions={PAGE_SIZES}
              onPageSizeChange={onPageSizeChange}
            />
          }
        />
      </QueryState>
    </>
  )
}

function UserFilters({ q, status, summary }: { q: string; status: UserStatusFilter | undefined; summary?: string }) {
  const navigate = useNavigate()
  const form = useForm({
    defaultValues: { q, status: status ?? '' },
    onSubmit: async ({ value }) => {
      const trimmed = value.q.trim()
      const nextStatus = value.status === '' ? undefined : (value.status as UserStatusFilter)
      await navigate({ to: '/admin/users', search: { q: trimmed || undefined, status: nextStatus } })
    },
  })

  return (
    <form
      role="search"
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit()
      }}
    >
      <FilterToolbar summary={summary}>
        <form.Field name="q">
          {(field) => (
            <SearchInput
              id="users-search"
              label="Tìm theo tên đăng nhập, email hoặc tên hiển thị"
              value={field.state.value}
              onChange={(e) => field.handleChange(e.target.value)}
            />
          )}
        </form.Field>
        <form.Field name="status">
          {(field) => (
            <FilterSelect
              id="users-status"
              label="Lọc theo trạng thái"
              allLabel={`${'Trạng thái'}: ${'Tất cả'}`}
              options={USER_STATUS_FILTER_KEYS.map((key) => ({ value: key, label: userStatusLabel(USER_STATUS_FILTERS[key]) }))}
              className="w-48"
              value={field.state.value}
              onChange={(value) => {
                field.handleChange(value)
                void form.handleSubmit()
              }}
            />
          )}
        </form.Field>
        <Button type="submit" variant="secondary">
          <Search aria-hidden />
          Tìm kiếm
        </Button>
        {(q || status) && (
          <Link to="/admin/users" search={{}} className={buttonClasses('ghost')}>
            <X aria-hidden />
            Xóa bộ lọc
          </Link>
        )}
      </FilterToolbar>
    </form>
  )
}
