import {
  createColumnHelper,
  type RowData,
  type TableOptions,
  tableFeatures,
  useTable,
} from '@tanstack/react-table'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '../lib/cn'
import { Button } from './button'
import { TableSkeleton } from './feedback'
import { NativeSelect } from './input'
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from './table'

/** Core-only table: rows are fetched, filtered and paginated by the server. */
export const tableFeaturesConfig = tableFeatures({})
export type AppTableFeatures = typeof tableFeaturesConfig

export function createAppColumnHelper<TData extends RowData>() {
  return createColumnHelper<AppTableFeatures, TData>()
}

export type AppColumns<TData extends RowData> = TableOptions<AppTableFeatures, TData>['columns']

declare module '@tanstack/react-table' {
  interface ColumnMeta<TFeatures, TData extends RowData, TValue> {
    /** Right-aligned, tabular numerals. */
    numeric?: boolean
    className?: string
  }
}

export interface DataTableProps<TData extends RowData> {
  columns: AppColumns<TData>
  data: ReadonlyArray<TData>
  getRowId: (row: TData, index: number) => string
  /** Accessible table name. */
  label: string
  /** Shown in place of rows when there are none. */
  empty: ReactNode
  loading?: boolean
  loadingLabel?: string
  footer?: ReactNode
  className?: string
}

/** Dense (40–44px rows) headless TanStack table with sticky header. */
export function DataTable<TData extends RowData>({
  columns,
  data,
  getRowId,
  label,
  empty,
  loading,
  loadingLabel = label,
  footer,
  className,
}: DataTableProps<TData>) {
  const table = useTable({ features: tableFeaturesConfig, columns, data, getRowId: (row, index) => getRowId(row, index) })
  if (loading) return <TableSkeleton label={loadingLabel} columns={Math.min(table.getAllLeafColumns().length, 5)} />
  const rows = table.getRowModel().rows
  return (
    <TableContainer className={className}>
      <Table aria-label={label}>
        <TableHeader>
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id}>
              {group.headers.map((header) => {
                const meta = header.column.columnDef.meta
                return (
                  <TableHead key={header.id} className={cn(meta?.numeric && 'text-right', meta?.className)}>
                    {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                  </TableHead>
                )
              })}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={table.getAllLeafColumns().length} className="h-auto p-0">
                {empty}
              </TableCell>
            </TableRow>
          ) : (
            rows.map((row) => (
              <TableRow key={row.id}>
                {row.getAllCells().map((cell) => {
                  const meta = cell.column.columnDef.meta
                  return (
                    <TableCell key={cell.id} className={cn(meta?.numeric && 'text-right tabular-nums', meta?.className)}>
                      <table.FlexRender cell={cell} />
                    </TableCell>
                  )
                })}
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
      {footer}
    </TableContainer>
  )
}

export interface CursorPaginationProps {
  /** 1-based number of the page being shown. */
  page: number
  hasPrevious: boolean
  hasNext: boolean
  onPrevious: () => void
  onNext: () => void
  pageSize: number
  pageSizeOptions?: readonly number[]
  onPageSizeChange?: (size: number) => void
  labels: { page: string; previous: string; next: string; rowsPerPage: string }
  busy?: boolean
}

/** Compact pagination for cursor-based lists (the server returns a next-page token). */
export function CursorPagination({
  page,
  hasPrevious,
  hasNext,
  onPrevious,
  onNext,
  pageSize,
  pageSizeOptions = [10, 25, 50],
  onPageSizeChange,
  labels,
  busy,
}: CursorPaginationProps) {
  return (
    <nav
      aria-label={labels.page}
      className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-2 text-body-sm text-muted"
    >
      <div className="flex items-center gap-2">
        {onPageSizeChange && (
          <>
            <label htmlFor="rows-per-page">{labels.rowsPerPage}</label>
            <NativeSelect
              id="rows-per-page"
              className="h-8 w-20"
              value={pageSize}
              onChange={(event) => onPageSizeChange(Number(event.target.value))}
            >
              {pageSizeOptions.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </NativeSelect>
          </>
        )}
      </div>
      <div className="flex items-center gap-2">
        <span className="tabular-nums" aria-live="polite">
          {labels.page} {page}
        </span>
        <Button variant="secondary" size="sm" disabled={!hasPrevious || busy} onClick={onPrevious}>
          <ChevronLeft aria-hidden />
          {labels.previous}
        </Button>
        <Button variant="secondary" size="sm" disabled={!hasNext || busy} onClick={onNext}>
          {labels.next}
          <ChevronRight aria-hidden />
        </Button>
      </div>
    </nav>
  )
}
