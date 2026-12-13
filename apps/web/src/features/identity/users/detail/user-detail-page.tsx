import type { JSX } from 'react'
import { useQuery } from '@connectrpc/connect-query'
import { useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { UserService } from '@vietstar/api-client/identity/users'
import { Alert, Tabs, TabsContent, TabsList, TabsTrigger } from '@vietstar/ui'
import { KeyRound, ShieldCheck, UserRound } from 'lucide-react'
import { QueryState } from '../../../../components/states'
import { UserHeader } from './user-header'
import { ProfileTab } from './profile-tab'
import { RoleAssignmentsPanel } from './role-assignments-panel'
import { DirectGrantsPanel } from './direct-grants-panel'
import { EffectiveTab } from './effective-tab'
import type { UserDetailTab } from '../search'

export function UserDetailPage(): JSX.Element {
  const { userId } = useParams({ from: '/_app/admin/users/$userId' })
  const { created, tab = 'profile' } = useSearch({ from: '/_app/admin/users/$userId' })
  const navigate = useNavigate()
  const userQuery = useQuery(UserService.method.getUser, { userId })
  const user = userQuery.data?.user

  return (
    <>
      <QueryState query={userQuery}>
        {user && (
          <>
            <UserHeader user={user} />
            {created && (
              <Alert tone="success" className="mb-4">
                {`Đã tạo người dùng ${user.username} và gửi email kích hoạt.`}
              </Alert>
            )}
            <Tabs
              value={tab}
              onValueChange={(value) =>
                void navigate({
                  to: '/admin/users/$userId',
                  params: { userId },
                  search: { tab: value === 'profile' ? undefined : (value as UserDetailTab) },
                  replace: true,
                })
              }
            >
              <TabsList>
                <TabsTrigger value="profile">
                  <UserRound aria-hidden />
                  Hồ sơ
                </TabsTrigger>
                <TabsTrigger value="access">
                  <KeyRound aria-hidden />
                  Vai trò &amp; quyền trực tiếp
                </TabsTrigger>
                <TabsTrigger value="effective">
                  <ShieldCheck aria-hidden />
                  Kiểm tra quyền hiệu lực (PBAC)
                </TabsTrigger>
              </TabsList>
              {/* Kept mounted so unsaved profile edits survive switching tabs. */}
              <TabsContent value="profile" forceMount className="data-[state=inactive]:hidden">
                <ProfileTab user={user} />
              </TabsContent>
              <TabsContent value="access" className="space-y-4">
                <RoleAssignmentsPanel userId={user.id} />
                <DirectGrantsPanel userId={user.id} />
              </TabsContent>
              <TabsContent value="effective">
                <EffectiveTab userId={user.id} />
              </TabsContent>
            </Tabs>
          </>
        )}
      </QueryState>
    </>
  )
}
