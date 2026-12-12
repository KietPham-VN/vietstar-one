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
  CursorPagination,
  createAppColumnHelper,
  DataTable,
  EmptyState,
  FilterToolbar,
  PageHeader,
  SearchInput,
} from '@vietstar/ui'
import { Search, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DateTime } from '../../components/identity-labels'
import { QueryState } from '../../components/states'

const helper = createAppColumnHelper<AuditRecord>()
const PAGE_SIZE = 50
const NO_RECORDS: AuditRecord[] = []

function Mono({ value }: { value: string }) {
  return value ? <Code className="break-all">{value}</Code> : <span className="text-faint">—</span>
}

export function AuditPage(): JSX.Element {
  const { t } = useTranslation()
  const { resourceId } = useSearch({ from: '/_app/admin/audit' })
  return (
    <>
      <PageHeader title={t('audit.title')} description={t('audit.description')} />
      <AuditTable key={resourceId ?? ''} resourceId={resourceId} />
    </>
  )
}

function AuditTable({ resourceId }: { resourceId: string | undefined }) {
  const { t } = useTranslation()
  const [pageIndex, setPageIndex] = useState(0)
  const records = useInfiniteQuery(
    AuditService.method.listAuditRecords,
    { pageSize: PAGE_SIZE, pageToken: '', resourceId: resourceId ?? '' },
    { pageParamKey: 'pageToken', getNextPageParam: (last) => last.nextPageToken || undefined },
  )
  const pages = records.data?.pages ?? []
  const rows = pages[pageIndex]?.records ?? NO_RECORDS
  const hasNext = pageIndex < pages.length - 1 || Boolean(records.hasNextPage)

  async function next() {
    if (pageIndex >= pages.length - 1) await records.fetchNextPage()
    setPageIndex((index) => index + 1)
  }

  const columns: AppColumns<AuditRecord> = useMemo(
    () =>
      helper.columns([
        helper.display({
          id: 'occurredAt',
          header: () => t('audit.occurredAt'),
          cell: (info) => <DateTime value={info.row.original.occurredAt} />,
        }),
        helper.accessor('action', { header: () => t('audit.action'), cell: (info) => <Mono value={info.getValue()} /> }),
        helper.display({
          id: 'resource',
          header: () => t('ui.audit.resource'),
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
        helper.accessor('actorId', { header: () => t('audit.actor'), cell: (info) => <Mono value={info.getValue()} /> }),
        helper.accessor('requestId', { header: () => t('audit.requestId'), cell: (info) => <Mono value={info.getValue()} /> }),
      ]),
    [t],
  )

  return (
    <>
      <AuditFilter resourceId={resourceId ?? ''} summary={records.data ? t('ui.audit.resultCount', { count: rows.length }) : undefined} />
      <QueryState query={records} skeleton={{ columns: 5, rows: 8 }}>
        <DataTable
          label={t('audit.title')}
          columns={columns}
          data={rows}
          getRowId={(row) => row.id}
          empty={<EmptyState title={t('audit.empty')} />}
          footer={
            (pageIndex > 0 || hasNext) && (
              <CursorPagination
                page={pageIndex + 1}
                hasPrevious={pageIndex > 0}
                hasNext={hasNext}
                busy={records.isFetchingNextPage}
                onPrevious={() => setPageIndex((index) => Math.max(0, index - 1))}
                onNext={() => void next()}
                pageSize={PAGE_SIZE}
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

function AuditFilter({ resourceId, summary }: { resourceId: string; summary?: string }) {
  const { t } = useTranslation()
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
              label={t('audit.filterLabel')}
              inputClassName="font-mono"
              value={field.state.value}
              onChange={(e) => field.handleChange(e.target.value)}
            />
          )}
        </form.Field>
        <Button type="submit" variant="secondary">
          <Search aria-hidden />
          {t('common.search')}
        </Button>
        {resourceId && (
          <Link to="/admin/audit" search={{}} className={buttonClasses('ghost')}>
            <X aria-hidden />
            {t('common.clear')}
          </Link>
        )}
      </FilterToolbar>
    </form>
  )
}
