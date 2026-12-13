import type { Timestamp } from '@bufbuild/protobuf/wkt'
import { useTranslation } from 'react-i18next'
import { formatTimestamp } from '../lib/format'

/** A timestamp in the interface language, kept on one line. */
export function DateTime({ value }: { value: Timestamp | undefined }) {
  const { i18n } = useTranslation()
  return <span className="whitespace-nowrap tabular-nums">{formatTimestamp(value, i18n.language)}</span>
}

/** An expiry, or "never" when there is none. */
export function Expiry({ value }: { value: Timestamp | undefined }) {
  const { t } = useTranslation()
  return value ? <DateTime value={value} /> : <span className="text-muted">{t('common.never')}</span>
}
