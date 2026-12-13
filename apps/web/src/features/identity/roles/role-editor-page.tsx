import type { JSX } from 'react'
import { useQuery } from '@connectrpc/connect-query'
import { Link, useParams } from '@tanstack/react-router'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { PageHeader } from '@vietstar/ui'
import { ArrowLeft } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { QueryState } from '../../../components/states'
import { RoleForm } from './role-form'

function BackToRoles() {
  const { t } = useTranslation()
  return (
    <div className="mb-3">
      <Link to="/admin/roles" className="inline-flex items-center gap-1.5 text-label-md text-muted hover:text-foreground">
        <ArrowLeft aria-hidden className="size-3.5" />
        {t('roles.editor.backToList')}
      </Link>
    </div>
  )
}

export function RoleCreatePage(): JSX.Element {
  const { t } = useTranslation()
  return (
    <>
      <BackToRoles />
      <PageHeader title={t('roles.editor.createTitle')} description={t('roles.description')} />
      <RoleForm />
    </>
  )
}

export function RoleEditPage(): JSX.Element {
  const { t } = useTranslation()
  const { roleId } = useParams({ from: '/_app/admin/roles/$roleId' })
  const roleQuery = useQuery(RoleService.method.getRole, { roleId })
  const role = roleQuery.data?.role
  return (
    <>
      <BackToRoles />
      <QueryState query={roleQuery}>{role && <RoleForm key={role.id} role={role} />}</QueryState>
      {!role && roleQuery.isPending && <PageHeader title={t('roles.title')} />}
    </>
  )
}

/** Create (no `role`) or edit form: details plus the permission matrix over the server catalog. */
