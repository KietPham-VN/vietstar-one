import type { Timestamp } from '@bufbuild/protobuf/wkt'
import { formatTimestamp } from '../lib/format'

/** A timestamp in Vietnamese format, kept on one line. */
export function DateTime({ value }: { value: Timestamp | undefined }) {
  return <span className="whitespace-nowrap tabular-nums">{formatTimestamp(value)}</span>
}

/** An expiry, or "never" when there is none. */
export function Expiry({ value }: { value: Timestamp | undefined }) {
  return value ? <DateTime value={value} /> : <span className="text-muted">Không giới hạn</span>
}
