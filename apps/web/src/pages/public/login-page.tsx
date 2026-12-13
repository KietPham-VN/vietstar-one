import { type JSX, useEffect } from 'react'
import { Code } from '@connectrpc/connect'
import { useMutation } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { Link, useSearch } from '@tanstack/react-router'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { Button, Input, PasswordInput, SessionExpiredBanner } from '@vietstar/ui'
import { KeyRound, LockKeyhole, ShieldCheck, Timer } from 'lucide-react'
import { useCompleteSignIn } from '../../auth/use-complete-sign-in'
import { ErrorAlert } from '../../components/error-alert'
import { FormField } from '../../components/form-field'
import { announceSessionEvent, listenForSessionEvent } from '../../lib/session-broadcast'
import { requiredError } from '../../lib/validation'
import { PublicFrame } from './public-layout'

export function LoginPage(): JSX.Element {
  const { redirect, expired } = useSearch({ from: '/login' })
  const login = useMutation(AuthService.method.login)
  const completeSignIn = useCompleteSignIn(redirect)

  // Signing in from another tab signs this one in too (the cookie is shared).
  useEffect(() => listenForSessionEvent('signed-in', () => void completeSignIn()), [completeSignIn])

  const form = useForm({
    defaultValues: { identifier: '', password: '' },
    onSubmit: async ({ value, formApi }) => {
      try {
        await login.mutateAsync({ identifier: value.identifier.trim(), password: value.password })
      } catch {
        // Rendered from login.error below; never keep a rejected password around.
        // The redirect stays in the URL for the next attempt.
        formApi.setFieldValue('password', '')
        return
      }
      announceSessionEvent('signed-in')
      await completeSignIn()
    },
  })

  // Sign-in failures are deliberately generic; throttling gets its own message.
  const invalid = 'Thông tin đăng nhập không đúng.'
  const overrides = {
    [Code.Unauthenticated]: invalid,
    [Code.InvalidArgument]: invalid,
    [Code.NotFound]: invalid,
    [Code.PermissionDenied]: invalid,
    [Code.FailedPrecondition]: invalid,
    [Code.ResourceExhausted]: 'Bạn đã đăng nhập sai quá nhiều lần. Vui lòng thử lại sau ít phút.',
  }

  return (
    <PublicFrame>
      <div className="grid w-full max-w-[880px] overflow-hidden rounded-md border border-border bg-surface md:grid-cols-[1fr_1.1fr]">
        <aside className="hidden flex-col justify-between gap-8 bg-sidebar p-8 text-sidebar-foreground md:flex">
          <div className="space-y-3">
            <p className="text-label-sm text-sidebar-foreground uppercase">Chỉ dành cho nhân sự nội bộ</p>
            <p className="text-headline-lg text-sidebar-strong">Nền tảng vận hành nội bộ</p>
            <p className="text-body-md">Truy cập bằng tài khoản do quản trị viên cấp. Hệ thống không hỗ trợ tự đăng ký.</p>
          </div>
          <ul className="space-y-3 text-body-md">
            {[
              { icon: LockKeyhole, text: 'Phiên đăng nhập lưu trong cookie HttpOnly, có thời hạn và có thể thu hồi.' },
              { icon: ShieldCheck, text: 'Mọi thao tác quản trị được kiểm tra quyền trên máy chủ và ghi nhật ký.' },
              { icon: Timer, text: 'Đăng nhập sai nhiều lần sẽ bị tạm chặn trong thời gian ngắn.' },
            ].map(({ icon: Icon, text }) => (
              <li key={text} className="flex gap-3">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-sm bg-sidebar-hover text-sidebar-strong">
                  <Icon aria-hidden className="size-4" strokeWidth={1.75} />
                </span>
                <span className="pt-1">{text}</span>
              </li>
            ))}
          </ul>
        </aside>
        <div className="space-y-5 px-6 py-8 sm:px-10">
          <div className="space-y-1">
            <span className="mb-3 flex size-9 items-center justify-center rounded-sm bg-primary-container text-on-primary-container">
              <KeyRound aria-hidden className="size-5" strokeWidth={1.75} />
            </span>
            <h1 className="text-headline-lg text-foreground">Đăng nhập</h1>
            <p className="text-body-md text-muted">Hệ thống quản trị nội bộ Vietstar One</p>
          </div>
          {expired && !login.error && (
            <SessionExpiredBanner
              title="Phiên làm việc đã hết hạn"
              description="Vui lòng đăng nhập lại để tiếp tục. Thay đổi chưa lưu trên trang trước có thể đã bị mất."
            />
          )}
          <form
            noValidate
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault()
              void form.handleSubmit()
            }}
          >
            {login.error && <ErrorAlert error={login.error} overrides={overrides} />}
            <form.Field name="identifier" validators={{ onBlur: ({ value }) => requiredError(value) }}>
              {(field) => (
                <FormField id="login-identifier" label="Tên đăng nhập hoặc email" required errors={field.state.meta.errors}>
                  <Input
                    id="login-identifier"
                    name="username"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={field.state.value}
                    onChange={(e) => field.handleChange(e.target.value)}
                    onBlur={field.handleBlur}
                  />
                </FormField>
              )}
            </form.Field>
            <form.Field name="password" validators={{ onBlur: ({ value }) => (value ? undefined : 'Vui lòng nhập trường này.') }}>
              {(field) => (
                <FormField
                  id="login-password"
                  label="Mật khẩu"
                  required
                  errors={field.state.meta.errors}
                  labelAside={
                    <Link to="/forgot-password" className="text-label-md text-primary hover:underline">
                      Quên mật khẩu?
                    </Link>
                  }
                >
                  <PasswordInput
                    id="login-password"
                    name="password"
                    autoComplete="current-password"
                    maxLength={1024}
                    labels={{ show: 'Hiện mật khẩu', hide: 'Ẩn mật khẩu' }}
                    value={field.state.value}
                    onChange={(e) => field.handleChange(e.target.value)}
                    onBlur={field.handleBlur}
                  />
                </FormField>
              )}
            </form.Field>
            <form.Subscribe selector={(s) => s.isSubmitting}>
              {(isSubmitting) => (
                <Button type="submit" className="w-full" loading={isSubmitting}>
                  {isSubmitting ? 'Đang đăng nhập…' : 'Đăng nhập'}
                </Button>
              )}
            </form.Subscribe>
          </form>
        </div>
      </div>
    </PublicFrame>
  )
}
