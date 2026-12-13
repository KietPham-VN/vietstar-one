import type { JSX } from 'react'
import { useQuery } from '@connectrpc/connect-query'
import { useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { UserService } from '@vietstar/api-client/identity/users'
import { Alert, Tabs, TabsContent, TabsList, TabsTrigger } from '@vietstar/ui'
import { KeyRound, ShieldCheck, UserRound } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { QueryState } from '../../../../components/states'
import { UserHeader } from './user-header'
import { ProfileTab } from './profile-tab'
import { RoleAssignmentsPanel } from './role-assignments-panel'
import { DirectGrantsPanel } from './direct-grants-panel'
import { EffectiveTab } from './effective-tab'

export type UserDetailTab = 'profile' | 'access' | 'effective'

export function UserDetailPage(): JSX.Element {
  const { t } = useTranslation()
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
                {t('users.create.success', { username: user.username })}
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
                  {t('ui.userDetail.tabProfile')}
                </TabsTrigger>
                <TabsTrigger value="access">
                  <KeyRound aria-hidden />
                  {t('ui.userDetail.tabAccess')}
                </TabsTrigger>
                <TabsTrigger value="effective">
                  <ShieldCheck aria-hidden />
                  {t('ui.userDetail.tabEffective')}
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

/** Refreshes everything that a change to a user's access can affect. */
