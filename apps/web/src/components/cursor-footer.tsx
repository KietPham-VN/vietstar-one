import { Alert, Button, CursorPagination } from '@vietstar/ui'
import type { CursorPages } from '../lib/cursor-pages'
import { errorMessage } from '../lib/errors'

/**
 * Table footer for cursor-paginated lists: the pager, plus an inline error
 * with a retry when the next page failed to load. Renders nothing for a
 * single page of results.
 */
export function CursorFooter<Page>({
  pages,
  rowCount,
  pageSize,
  pageSizeOptions,
  onPageSizeChange,
}: {
  pages: CursorPages<Page>
  rowCount: number
  pageSize: number
  pageSizeOptions?: readonly number[]
  onPageSizeChange?: (size: number) => void
}) {
  const sizable = onPageSizeChange !== undefined && rowCount > 0
  if (!pages.hasPrevious && !pages.hasNext && !sizable) return null
  return (
    <>
      {pages.nextError !== undefined && (
        <div className="border-t border-border px-4 py-3">
          <Alert
            tone="error"
            title="Không tải được trang tiếp theo"
            action={
              <Button variant="secondary" size="sm" loading={pages.busy} onClick={() => void pages.next()}>
                Thử lại
              </Button>
            }
          >
            {errorMessage(pages.nextError)}
          </Alert>
        </div>
      )}
      <CursorPagination
        page={pages.pageIndex + 1}
        hasPrevious={pages.hasPrevious}
        hasNext={pages.hasNext}
        busy={pages.busy}
        onPrevious={pages.previous}
        onNext={() => void pages.next()}
        pageSize={pageSize}
        pageSizeOptions={pageSizeOptions}
        onPageSizeChange={onPageSizeChange}
        labels={{
          page: 'Trang',
          previous: 'Trước',
          next: 'Sau',
          rowsPerPage: 'Số dòng mỗi trang',
        }}
      />
    </>
  )
}
