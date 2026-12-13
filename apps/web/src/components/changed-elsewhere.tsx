import { Alert, Button } from '@vietstar/ui'
import type { EditBaseline } from '../lib/edit-baseline'

/** Warns that the record changed elsewhere while this form had unsaved edits. */
export function ChangedElsewhereAlert({ baseline, className }: { baseline: EditBaseline; className?: string }) {
  if (!baseline.changedElsewhere) return null
  return (
    <Alert
      tone="warning"
      className={className}
      title="Đã được người khác thay đổi"
      action={
        <Button variant="secondary" size="sm" onClick={baseline.discard}>
          Bỏ thay đổi của tôi
        </Button>
      }
    >
      Các thay đổi chưa lưu của bạn vẫn được giữ, nhưng sẽ không lưu được cho đến khi bạn bỏ chúng và bắt đầu từ phiên bản mới nhất.
    </Alert>
  )
}
