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
  CursorPagination,
  createAppColumnHelper,
  DataTable,
  EmptyState,
  FilterToolbar,
  Label,
  NativeSelect,
  PageHeader,
  SearchInput,
} from '@vietstar/ui'
import { Plus, Search, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useCan } from '../../auth/current-user-context'
import { DateTime, StatusBadge } from '../../components/identity-labels'
import { QueryState } from '../../components/states'
import { statusKey } from '../../lib/labels'
import { P } from '../../lib/permissions'

const USER_STATUS_FILTERS = {
  pending: UserStatus.PENDING_ACTIVATION,
  active: UserStatus.ACTIVE,
  disabled: UserStatus.DISABLED,
} as const
type UserStatusFilter = keyof typeof USER_STATUS_FILTERS

const helper = createAppColumnHelper<User>()
const PAGE_SIZES = [10, 25, 50] as const
const NO_USERS: User[] = []

export function UsersListPage(): JSX.Element {
  const { t } = useTranslation()
  const can = useCan()
  const { q, status } = useSearch({ from: '/_app/admin/users' })
  const [pageSize, setPageSize] = useState<number>(25)

  return (
    <>
      <PageHeader
        title={t('users.title')}
        description={t('users.description')}
        actions={
          can(P.usersCreate) && (
            <Link to="/admin/users/new" className={buttonClasses('primary')}>
              <Plus aria-hidden />
              {t('users.new')}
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
  const { t } = useTranslation()
  const [pageIndex, setPageIndex] = useState(0)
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
  const pages = users.data?.pages ?? []
  const rows = pages[pageIndex]?.users ?? NO_USERS
  const hasNext = pageIndex < pages.length - 1 || Boolean(users.hasNextPage)

  async function next() {
    if (pageIndex >= pages.length - 1) await users.fetchNextPage()
    setPageIndex((index) => index + 1)
  }

  const columns: AppColumns<User> = useMemo(
    () =>
      helper.columns([
        helper.display({
          id: 'user',
          header: () => t('ui.users.user'),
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
        helper.accessor('email', { header: () => t('fields.email'), cell: (info) => <span className="text-muted">{info.getValue()}</span> }),
        helper.display({ id: 'status', header: () => t('fields.status'), cell: (info) => <StatusBadge status={info.row.original.status} /> }),
        helper.display({ id: 'created', header: () => t('fields.createdAt'), cell: (info) => <DateTime value={info.row.original.createdAt} /> }),
        helper.display({ id: 'updated', header: () => t('fields.updatedAt'), cell: (info) => <DateTime value={info.row.original.updatedAt} /> }),
      ]),
    [t],
  )

  return (
    <>
      <UserFilters
        key={`${q ?? ''}|${status ?? ''}`}
        q={q ?? ''}
        status={status}
        summary={users.data ? t('ui.users.resultCount', { count: rows.length }) : undefined}
      />
      <QueryState query={users} skeleton={{ columns: 5 }}>
        <DataTable
          label={t('users.title')}
          columns={columns}
          data={rows}
          getRowId={(row) => row.id}
          empty={<EmptyState title={t('users.empty')} />}
          footer={
            (pageIndex > 0 || hasNext || rows.length > 0) && (
              <CursorPagination
                page={pageIndex + 1}
                hasPrevious={pageIndex > 0}
                hasNext={hasNext}
                busy={users.isFetchingNextPage}
                onPrevious={() => setPageIndex((index) => Math.max(0, index - 1))}
                onNext={() => void next()}
                pageSize={pageSize}
                pageSizeOptions={PAGE_SIZES}
                onPageSizeChange={onPageSizeChange}
                labels={{
                  page: t('ui.pagination.page'),
                  previous: t('ui.pagination.previous'),
                  next: t('ui.pagination.next'),
                  rowsPerPage: t('ui.pagination.rowsPerPage'),
                }}
              />
            )
          }
        />
      </QueryState>
    </>
  )
}

function UserFilters({ q, status, summary }: { q: string; status: UserStatusFilter | undefined; summary?: string }) {
  const { t } = useTranslation()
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
              label={t('users.searchLabel')}
              value={field.state.value}
              onChange={(e) => field.handleChange(e.target.value)}
            />
          )}
        </form.Field>
        <form.Field name="status">
          {(field) => (
            <div>
              <Label htmlFor="users-status" className="sr-only">
                {t('users.statusFilter')}
              </Label>
              <NativeSelect
                id="users-status"
                className="w-48"
                value={field.state.value}
                onChange={(e) => {
                  field.handleChange(e.target.value)
                  void form.handleSubmit()
                }}
              >
                <option value="">
                  {t('fields.status')}: {t('common.all')}
                </option>
                {(Object.keys(USER_STATUS_FILTERS) as UserStatusFilter[]).map((key) => (
                  <option key={key} value={key}>
                    {t(statusKey(USER_STATUS_FILTERS[key]))}
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}
        </form.Field>
        <Button type="submit" variant="secondary">
          <Search aria-hidden />
          {t('common.search')}
        </Button>
        {(q || status) && (
          <Link to="/admin/users" search={{}} className={buttonClasses('ghost')}>
            <X aria-hidden />
            {t('common.clear')}
          </Link>
        )}
      </FilterToolbar>
    </form>
  )
}
