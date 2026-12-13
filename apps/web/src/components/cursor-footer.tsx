import { Alert, Button, CursorPagination } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import type { CursorPages } from '../lib/cursor-pages'
import { errorMessageKey } from '../lib/errors'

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
  const { t } = useTranslation()
  const sizable = onPageSizeChange !== undefined && rowCount > 0
  if (!pages.hasPrevious && !pages.hasNext && !sizable) return null
  return (
    <>
      {pages.nextError !== undefined && (
        <div className="border-t border-border px-4 py-3">
          <Alert
            tone="error"
            title={t('ui.pagination.nextFailed')}
            action={
              <Button variant="secondary" size="sm" loading={pages.busy} onClick={() => void pages.next()}>
                {t('common.retry')}
              </Button>
            }
          >
            {t(errorMessageKey(pages.nextError))}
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
          page: t('ui.pagination.page'),
          previous: t('ui.pagination.previous'),
          next: t('ui.pagination.next'),
          rowsPerPage: t('ui.pagination.rowsPerPage'),
        }}
      />
    </>
  )
}
