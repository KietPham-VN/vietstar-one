import type { Role } from '@vietstar/api-client/identity/roles'
import { Alert, Badge, Button, PageHeader } from '@vietstar/ui'
import { Lock, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

/** An existing role's title, system or custom badge, delete action and the system-role notice. */
export function RoleHeader({ role, onDelete }: { role: Role; onDelete?: () => void }) {
  const { t } = useTranslation()
  return (
    <>
      <PageHeader
        title={role.name}
        meta={
          role.system ? (
            <Badge tone="info">
              <Lock aria-hidden className="size-3" />
              {t('roles.systemBadge')}
            </Badge>
          ) : (
            <Badge>{t('ui.roles.custom')}</Badge>
          )
        }
        description={role.description || undefined}
        actions={
          onDelete && (
            <Button variant="destructive-outline" onClick={onDelete}>
              <Trash2 aria-hidden />
              {t('common.delete')}
            </Button>
          )
        }
      />
      {role.system && (
        <Alert tone="info" title={t('roles.systemBadge')}>
          {t('roles.editor.systemReadOnly')}
        </Alert>
      )}
    </>
  )
}
