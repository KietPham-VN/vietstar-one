import { useNavigate } from '@tanstack/react-router'
import { type CommandItem, CommandPalette } from '@vietstar/ui'
import { Plus } from 'lucide-react'
import type { PermissionCode } from '../../lib/permissions'
import { type Destination, QUICK_ACTIONS, visible } from './navigation'

/** Ctrl+K palette over the destinations and actions this user may open. */
export function QuickSearch({ destinations, can }: { destinations: readonly Destination[]; can: (code: PermissionCode) => boolean }) {
  const navigate = useNavigate()
  const pages: CommandItem[] = destinations.map(({ to, label, icon }) => ({
    id: to,
    label: label,
    group: 'Trang',
    keywords: to,
    icon,
    onSelect: () => void navigate({ to }),
  }))
  const actions: CommandItem[] = visible(QUICK_ACTIONS, can).map(({ id, to, label }) => ({
    id,
    label: label,
    group: 'Thao tác',
    icon: Plus,
    onSelect: () => void navigate({ to }),
  }))
  return (
    <CommandPalette
      items={[...pages, ...actions]}
      labels={{
        title: 'Tìm kiếm và điều hướng',
        placeholder: 'Tìm trang hoặc thao tác…',
        empty: 'Không có kết quả phù hợp.',
        trigger: 'Mở tìm kiếm nhanh',
      }}
    />
  )
}
