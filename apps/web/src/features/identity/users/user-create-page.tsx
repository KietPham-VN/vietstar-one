import type { JSX } from 'react'
import { useMutation } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { UserService } from '@vietstar/api-client/identity/users'
import { Alert, Button, buttonClasses, Input, PageHeader, Panel, PanelBody, PanelHeader } from '@vietstar/ui'
import { ErrorAlert } from '../../../components/error-alert'
import { FormField } from '../../../components/form-field'
import { useIdempotencyKey } from '../../../lib/idempotency'
import { invalidateServices } from '../../../lib/invalidate'
import { emailError, usernameError } from '../../../lib/validation'

export function UserCreatePage(): JSX.Element {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const create = useMutation(UserService.method.createUser)
  const idempotency = useIdempotencyKey()

  const form = useForm({
    defaultValues: { username: '', email: '', displayName: '' },
    onSubmit: async ({ value }) => {
      const input = {
        username: value.username.trim(),
        email: value.email.trim().toLowerCase(),
        displayName: value.displayName.trim(),
      }
      let userId: string | undefined
      try {
        const res = await idempotency.run(JSON.stringify(input), (idempotencyKey) => create.mutateAsync({ ...input, idempotencyKey }))
        userId = res.user?.id
      } catch {
        return
      }
      await invalidateServices(queryClient, UserService)
      if (userId) {
        await navigate({ to: '/admin/users/$userId', params: { userId }, search: { created: true } })
      } else {
        await navigate({ to: '/admin/users' })
      }
    },
  })

  return (
    <>
      <PageHeader
        title="Thêm người dùng"
        description="Tài khoản mới ở trạng thái chờ kích hoạt. Người dùng sẽ nhận email để tự đặt mật khẩu."
      />
      <Panel className="max-w-3xl">
        <PanelHeader title="Thông tin tài khoản" />
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            void form.handleSubmit()
          }}
        >
          <PanelBody className="space-y-4">
            {create.error && <ErrorAlert error={create.error} />}
            <div className="grid gap-4 sm:grid-cols-2">
              <form.Field name="username" validators={{ onBlur: ({ value }) => usernameError(value) }}>
                {(field) => (
                  <FormField
                    id="new-username"
                    label="Tên đăng nhập"
                    required
                    hint="Chữ thường, chữ số, dấu chấm, gạch dưới, gạch ngang; 3–64 ký tự."
                    errors={field.state.meta.errors}
                  >
                    <Input
                      id="new-username"
                      className="font-mono"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      maxLength={64}
                      value={field.state.value}
                      onChange={(e) => field.handleChange(e.target.value)}
                      onBlur={field.handleBlur}
                    />
                  </FormField>
                )}
              </form.Field>
              <form.Field
                name="displayName"
                validators={{ onBlur: ({ value }) => (value.trim() ? undefined : 'Vui lòng nhập trường này.') }}
              >
                {(field) => (
                  <FormField id="new-display-name" label="Tên hiển thị" required errors={field.state.meta.errors}>
                    <Input
                      id="new-display-name"
                      autoComplete="off"
                      value={field.state.value}
                      onChange={(e) => field.handleChange(e.target.value)}
                      onBlur={field.handleBlur}
                    />
                  </FormField>
                )}
              </form.Field>
              <form.Field name="email" validators={{ onBlur: ({ value }) => emailError(value) }}>
                {(field) => (
                  <FormField id="new-email" label="Email" required errors={field.state.meta.errors} className="sm:col-span-2">
                    <Input
                      id="new-email"
                      type="email"
                      autoComplete="off"
                      value={field.state.value}
                      onChange={(e) => field.handleChange(e.target.value)}
                      onBlur={field.handleBlur}
                    />
                  </FormField>
                )}
              </form.Field>
            </div>
            <Alert tone="info">
              Sau khi tạo, hệ thống gửi email kích hoạt để người dùng tự đặt mật khẩu. Vai trò và quyền được gán tại trang chi tiết người
              dùng.
            </Alert>
          </PanelBody>
          <div className="flex justify-end gap-2 border-t border-border bg-surface-subtle/50 px-4 py-3">
            <Link to="/admin/users" className={buttonClasses('secondary')}>
              Hủy
            </Link>
            <form.Subscribe selector={(s) => s.isSubmitting}>
              {(isSubmitting) => (
                <Button type="submit" loading={isSubmitting}>
                  Tạo người dùng
                </Button>
              )}
            </form.Subscribe>
          </div>
        </form>
      </Panel>
    </>
  )
}
