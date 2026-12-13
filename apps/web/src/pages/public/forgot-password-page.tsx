import type { JSX } from 'react'
import { useMutation } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { Link } from '@tanstack/react-router'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { Alert, Button, buttonClasses, Input } from '@vietstar/ui'
import { ArrowLeft, MailCheck } from 'lucide-react'
import { useState } from 'react'
import { FormField } from '../../components/form-field'
import { requiredError } from '../../lib/validation'
import { PublicLayout } from './public-layout'

function BackToLogin() {
  return (
    <Link to="/login" className="inline-flex items-center gap-1.5 text-label-md text-muted hover:text-foreground">
      <ArrowLeft aria-hidden className="size-3.5" />
      Quay lại đăng nhập
    </Link>
  )
}

export function ForgotPasswordPage(): JSX.Element {
  const [done, setDone] = useState(false)
  const request = useMutation(AuthService.method.requestPasswordReset)

  const form = useForm({
    defaultValues: { identifier: '' },
    onSubmit: async ({ value }) => {
      // The confirmation is identical whatever happens, so the page never
      // reveals whether an account exists (even on throttling or errors).
      await request.mutateAsync({ identifier: value.identifier.trim() }).catch(() => undefined)
      setDone(true)
    },
  })

  return (
    <PublicLayout
      title="Quên mật khẩu"
      description={done ? undefined : 'Nhập tên đăng nhập hoặc email. Nếu tài khoản tồn tại, chúng tôi sẽ gửi hướng dẫn đặt lại mật khẩu.'}
      icon={<MailCheck aria-hidden strokeWidth={1.75} />}
      aside={<BackToLogin />}
    >
      {done ? (
        <div className="space-y-4">
          <Alert tone="success">
            Nếu thông tin trùng khớp với một tài khoản, email hướng dẫn đặt lại mật khẩu đã được gửi. Vui lòng kiểm tra hộp thư.
          </Alert>
          <Link to="/login" className={buttonClasses('secondary', 'md', 'w-full')}>
            Quay lại đăng nhập
          </Link>
        </div>
      ) : (
        <form
          noValidate
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            void form.handleSubmit()
          }}
        >
          <form.Field name="identifier" validators={{ onBlur: ({ value }) => requiredError(value) }}>
            {(field) => (
              <FormField id="forgot-identifier" label="Tên đăng nhập hoặc email" required errors={field.state.meta.errors}>
                <Input
                  id="forgot-identifier"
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
          <form.Subscribe selector={(s) => s.isSubmitting}>
            {(isSubmitting) => (
              <Button type="submit" className="w-full" loading={isSubmitting}>
                {isSubmitting ? 'Đang gửi…' : 'Gửi hướng dẫn'}
              </Button>
            )}
          </form.Subscribe>
        </form>
      )}
    </PublicLayout>
  )
}
