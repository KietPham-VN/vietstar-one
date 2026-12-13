import type { JSX } from 'react'
import { useMutation } from '@connectrpc/connect-query'
import { useSearch } from '@tanstack/react-router'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { ShieldCheck } from 'lucide-react'
import { TokenPasswordPage } from './token-password-page'
import { useOneTimeToken } from './use-one-time-token'

export function ActivatePage(): JSX.Element {
  const search = useSearch({ from: '/activate' })
  const token = useOneTimeToken('/activate', search.token)
  const activate = useMutation(AuthService.method.activateAccount)

  return (
    <TokenPasswordPage
      idPrefix="activate"
      token={token}
      icon={<ShieldCheck aria-hidden strokeWidth={1.75} />}
      title="Kích hoạt tài khoản"
      description="Đặt mật khẩu để bắt đầu sử dụng tài khoản."
      submitLabel="Kích hoạt"
      successText="Tài khoản đã được kích hoạt. Bạn có thể đăng nhập ngay bây giờ."
      invalidTokenText="Liên kết kích hoạt không hợp lệ hoặc đã hết hạn. Vui lòng liên hệ quản trị viên."
      missingTokenText="Liên kết không đầy đủ. Vui lòng mở lại liên kết trong email."
      submit={(input) => activate.mutateAsync(input)}
    />
  )
}
