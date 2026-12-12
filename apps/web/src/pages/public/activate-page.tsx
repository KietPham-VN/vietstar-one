import type { JSX } from 'react'
import { useMutation } from '@connectrpc/connect-query'
import { useSearch } from '@tanstack/react-router'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { ShieldCheck } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { TokenPasswordPage } from './token-password-page'
import { useOneTimeToken } from './use-one-time-token'

export function ActivatePage(): JSX.Element {
  const { t } = useTranslation()
  const search = useSearch({ from: '/activate' })
  const token = useOneTimeToken('/activate', search.token)
  const activate = useMutation(AuthService.method.activateAccount)

  return (
    <TokenPasswordPage
      idPrefix="activate"
      token={token}
      icon={<ShieldCheck aria-hidden strokeWidth={1.75} />}
      title={t('auth.activate.title')}
      description={t('auth.activate.description')}
      submitLabel={t('auth.activate.submit')}
      successText={t('auth.activate.success')}
      invalidTokenText={t('auth.activate.invalidToken')}
      missingTokenText={t('auth.activate.missingToken')}
      submit={(input) => activate.mutateAsync(input)}
    />
  )
}
