import type { JSX } from 'react'
import { useMutation } from '@connectrpc/connect-query'
import { useSearch } from '@tanstack/react-router'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { KeyRound } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { TokenPasswordPage } from './token-password-page'
import { useOneTimeToken } from './use-one-time-token'

export function ResetPasswordPage(): JSX.Element {
  const { t } = useTranslation()
  const search = useSearch({ from: '/reset-password' })
  const token = useOneTimeToken('/reset-password', search.token)
  const complete = useMutation(AuthService.method.completePasswordReset)

  return (
    <TokenPasswordPage
      idPrefix="reset"
      token={token}
      icon={<KeyRound aria-hidden strokeWidth={1.75} />}
      title={t('auth.reset.title')}
      description={t('auth.reset.description')}
      submitLabel={t('auth.reset.submit')}
      successText={t('auth.reset.success')}
      invalidTokenText={t('auth.reset.invalidToken')}
      missingTokenText={t('auth.reset.missingToken')}
      submit={(input) => complete.mutateAsync(input)}
    />
  )
}
