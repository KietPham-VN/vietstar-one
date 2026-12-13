import type { User } from '@vietstar/api-client/identity'
import { Code, DescriptionList, Panel, PanelBody, PanelHeader } from '@vietstar/ui'
import { useCan } from '../../../../auth/current-user-context'
import { DateTime } from '../../../../components/date-time'
import { P } from '../../../../lib/permissions'
import { UserEditForm } from './user-edit-form'

export function ProfileTab({ user }: { user: User }) {
  const can = useCan()
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
      <Panel>
        <PanelHeader title="Thông tin cơ bản" />
        <UserEditForm key={user.id} user={user} readOnly={!can(P.usersUpdate)} />
      </Panel>
      <Panel>
        <PanelHeader title="Thông tin tài khoản" />
        <PanelBody>
          <DescriptionList
            className="sm:grid-cols-1 lg:grid-cols-1"
            items={[
              { term: 'Mã người dùng', detail: <Code className="break-all whitespace-normal">{user.id}</Code> },
              { term: 'Tên đăng nhập', detail: <Code>{user.username}</Code> },
              { term: 'Ngày tạo', detail: <DateTime value={user.createdAt} /> },
              { term: 'Cập nhật lần cuối', detail: <DateTime value={user.updatedAt} /> },
              { term: 'Phiên bản', detail: <Code>{user.version.toString()}</Code> },
            ]}
          />
        </PanelBody>
      </Panel>
    </div>
  )
}
