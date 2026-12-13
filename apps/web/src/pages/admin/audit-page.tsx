import type { JSX } from 'react'
import { useInfiniteQuery } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { type AuditRecord, AuditService } from '@vietstar/api-client/identity/audit'
import {
  type AppColumns,
  Button,
  buttonClasses,
  Code,
  createAppColumnHelper,
  DataTable,
  EmptyState,
  FilterToolbar,
  PageHeader,
  SearchInput,
} from '@vietstar/ui'
import { Search, X } from 'lucide-react'
import { useMemo } from 'react'
import { CursorFooter } from '../../components/cursor-footer'
import { DateTime } from '../../components/date-time'
import { QueryState } from '../../components/states'
import { useCursorPages } from '../../lib/cursor-pages'

const helper = createAppColumnHelper<AuditRecord>()
const PAGE_SIZE = 50
const NO_RECORDS: AuditRecord[] = []

function Mono({ value }: { value: string }) {
  return value ? <Code className="break-all">{value}</Code> : <span className="text-faint">—</span>
}

export function AuditPage(): JSX.Element {
  const { resourceId } = useSearch({ from: '/_app/admin/audit' })
  return (
    <>
      <PageHeader title="Nhật ký kiểm tra" description="Các sự kiện bảo mật được ghi lại bởi hệ thống." />
      <AuditTable key={resourceId ?? ''} resourceId={resourceId} />
    </>
  )
}

function AuditTable({ resourceId }: { resourceId: string | undefined }) {
  const records = useInfiniteQuery(
    AuditService.method.listAuditRecords,
    { pageSize: PAGE_SIZE, pageToken: '', resourceId: resourceId ?? '' },
    { pageParamKey: 'pageToken', getNextPageParam: (last) => last.nextPageToken || undefined },
  )
  const pages = useCursorPages(records)
  const rows = pages.page?.records ?? NO_RECORDS

  const columns: AppColumns<AuditRecord> = useMemo(
    () =>
      helper.columns([
        helper.display({
          id: 'occurredAt',
          header: () => 'Thời điểm',
          cell: (info) => <DateTime value={info.row.original.occurredAt} />,
        }),
        helper.accessor('action', { header: () => 'Hành động', cell: (info) => <Mono value={info.getValue()} /> }),
        helper.display({
          id: 'resource',
          header: () => 'Đối tượng',
          cell: (info) => (
            <div className="min-w-0">
              <Mono value={info.row.original.resourceType} />
              {info.row.original.resourceId && (
                <Link
                  to="/admin/audit"
                  search={{ resourceId: info.row.original.resourceId }}
                  className="block font-mono text-mono-sm text-muted hover:text-primary hover:underline"
                >
                  {info.row.original.resourceId}
                </Link>
              )}
            </div>
          ),
        }),
        helper.accessor('actorId', { header: () => 'Người thực hiện', cell: (info) => <Mono value={info.getValue()} /> }),
        helper.accessor('requestId', { header: () => 'Mã yêu cầu', cell: (info) => <Mono value={info.getValue()} /> }),
      ]),
    [],
  )

  return (
    <>
      <AuditFilter resourceId={resourceId ?? ''} summary={records.data ? `${rows.length} bản ghi trên trang này` : undefined} />
      <QueryState query={records} skeleton={{ columns: 5, rows: 8 }}>
        <DataTable
          label="Nhật ký kiểm tra"
          columns={columns}
          data={rows}
          getRowId={(row) => row.id}
          empty={<EmptyState title="Không có bản ghi nào." />}
          footer={<CursorFooter pages={pages} rowCount={rows.length} pageSize={PAGE_SIZE} />}
        />
      </QueryState>
    </>
  )
}

function AuditFilter({ resourceId, summary }: { resourceId: string; summary?: string }) {
  const navigate = useNavigate()
  const form = useForm({
    defaultValues: { resourceId },
    onSubmit: async ({ value }) => {
      await navigate({ to: '/admin/audit', search: { resourceId: value.resourceId.trim() || undefined } })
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
        <form.Field name="resourceId">
          {(field) => (
            <SearchInput
              id="audit-resource"
              label="Lọc theo mã đối tượng"
              inputClassName="font-mono"
              value={field.state.value}
              onChange={(e) => field.handleChange(e.target.value)}
            />
          )}
        </form.Field>
        <Button type="submit" variant="secondary">
          <Search aria-hidden />
          Tìm kiếm
        </Button>
        {resourceId && (
          <Link to="/admin/audit" search={{}} className={buttonClasses('ghost')}>
            <X aria-hidden />
            Xóa bộ lọc
          </Link>
        )}
      </FilterToolbar>
    </form>
  )
}
