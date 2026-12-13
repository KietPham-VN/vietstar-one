import type { User } from '@vietstar/api-client/identity'
import { Code, DescriptionList, Panel, PanelBody, PanelHeader } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { useCan } from '../../../../auth/current-user-context'
import { DateTime } from '../../../../components/date-time'
import { P } from '../../../../lib/permissions'
import { UserEditForm } from './user-edit-form'

export function ProfileTab({ user }: { user: User }) {
  const { t } = useTranslation()
  const can = useCan()
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
      <Panel>
        <PanelHeader title={t('users.detail.profile')} />
        <UserEditForm key={user.id} user={user} readOnly={!can(P.usersUpdate)} />
      </Panel>
      <Panel>
        <PanelHeader title={t('ui.users.accountInfo')} />
        <PanelBody>
          <DescriptionList
            className="sm:grid-cols-1 lg:grid-cols-1"
            items={[
              { term: t('ui.users.id'), detail: <Code className="break-all whitespace-normal">{user.id}</Code> },
              { term: t('fields.username'), detail: <Code>{user.username}</Code> },
              { term: t('fields.createdAt'), detail: <DateTime value={user.createdAt} /> },
              { term: t('fields.updatedAt'), detail: <DateTime value={user.updatedAt} /> },
              { term: t('fields.version'), detail: <Code>{user.version.toString()}</Code> },
            ]}
          />
        </PanelBody>
      </Panel>
    </div>
  )
}
