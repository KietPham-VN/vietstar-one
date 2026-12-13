import type { JSX } from 'react'
import { useMutation } from '@connectrpc/connect-query'
import { useSearch } from '@tanstack/react-router'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { KeyRound } from 'lucide-react'
import { TokenPasswordPage } from './token-password-page'
import { useOneTimeToken } from './use-one-time-token'

export function ResetPasswordPage(): JSX.Element {
  const search = useSearch({ from: '/reset-password' })
  const token = useOneTimeToken('/reset-password', search.token)
  const complete = useMutation(AuthService.method.completePasswordReset)

  return (
    <TokenPasswordPage
      idPrefix="reset"
      token={token}
      icon={<KeyRound aria-hidden strokeWidth={1.75} />}
      title="Đặt lại mật khẩu"
      description="Chọn mật khẩu mới cho tài khoản của bạn."
      submitLabel="Đặt lại mật khẩu"
      successText="Mật khẩu đã được đặt lại. Mọi phiên đăng nhập cũ đã bị đăng xuất."
      invalidTokenText="Liên kết đặt lại mật khẩu không hợp lệ hoặc đã hết hạn. Vui lòng yêu cầu liên kết mới."
      missingTokenText="Liên kết không đầy đủ. Vui lòng mở lại liên kết trong email."
      submit={(input) => complete.mutateAsync(input)}
    />
  )
}
