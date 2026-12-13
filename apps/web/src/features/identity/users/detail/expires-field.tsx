import { Input, Label } from '@vietstar/ui'

export function ExpiresField({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>
        Hết hạn <span className="text-muted">(không bắt buộc)</span>
      </Label>
      <Input id={id} type="datetime-local" className="tabular-nums" value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  )
}
