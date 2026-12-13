import { Input, Label } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'

export function ExpiresField({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>
        {t('fields.expiresAt')} <span className="text-muted">({t('common.optional')})</span>
      </Label>
      <Input id={id} type="datetime-local" className="tabular-nums" value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  )
}
