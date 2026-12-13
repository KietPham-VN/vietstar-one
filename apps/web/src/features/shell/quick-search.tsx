import { useNavigate } from '@tanstack/react-router'
import { type CommandItem, CommandPalette } from '@vietstar/ui'
import { Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { CurrentUser } from '../../auth/current-user-context'
import { hasGlobalPermission, P } from '../../lib/permissions'
import type { NavItem } from './navigation'

/** Ctrl+K palette over the destinations and actions this user may open. */
export function QuickSearch({ items, permissions }: { items: readonly NavItem[]; permissions: CurrentUser['permissions'] }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const pages: CommandItem[] = items.map(({ to, label, icon }) => ({
    id: to,
    label: t(label),
    group: t('ui.command.pages'),
    keywords: to,
    icon,
    onSelect: () => void navigate({ to }),
  }))
  const actions: CommandItem[] = [
    ...(hasGlobalPermission(permissions, P.usersCreate)
      ? [{ id: 'new-user', label: t('users.new'), group: t('ui.command.actions'), icon: Plus, onSelect: () => void navigate({ to: '/admin/users/new' }) }]
      : []),
    ...(hasGlobalPermission(permissions, P.productsCreate)
      ? [
          {
            id: 'new-product',
            label: t('catalog.list.new'),
            group: t('ui.command.actions'),
            icon: Plus,
            onSelect: () => void navigate({ to: '/admin/products/new' }),
          },
        ]
      : []),
    ...(hasGlobalPermission(permissions, P.rolesCreate)
      ? [{ id: 'new-role', label: t('roles.new'), group: t('ui.command.actions'), icon: Plus, onSelect: () => void navigate({ to: '/admin/roles/new' }) }]
      : []),
  ]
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
