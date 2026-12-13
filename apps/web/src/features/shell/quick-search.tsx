import { useNavigate } from '@tanstack/react-router'
import { type CommandItem, CommandPalette } from '@vietstar/ui'
import { Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { PermissionCode } from '../../lib/permissions'
import { type Destination, QUICK_ACTIONS, visible } from './navigation'

/** Ctrl+K palette over the destinations and actions this user may open. */
export function QuickSearch({ destinations, can }: { destinations: readonly Destination[]; can: (code: PermissionCode) => boolean }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const pages: CommandItem[] = destinations.map(({ to, label, icon }) => ({
    id: to,
    label: t(label),
    group: t('ui.command.pages'),
    keywords: to,
    icon,
    onSelect: () => void navigate({ to }),
  }))
  const actions: CommandItem[] = visible(QUICK_ACTIONS, can).map(({ id, to, label }) => ({
    id,
    label: t(label),
    group: t('ui.command.actions'),
    icon: Plus,
    onSelect: () => void navigate({ to }),
  }))
  return (
    <CommandPalette
      items={[...pages, ...actions]}
      labels={{
        title: t('ui.command.title'),
        placeholder: t('ui.command.placeholder'),
        empty: t('ui.command.empty'),
        trigger: t('ui.command.trigger'),
      }}
    />
  )
}
