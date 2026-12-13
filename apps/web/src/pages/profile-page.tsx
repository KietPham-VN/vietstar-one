import type { JSX } from 'react'
import { Code } from '@connectrpc/connect'
import { useMutation } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { AuthService } from '@vietstar/api-client/identity/auth'
import {
  Avatar,
  Button,
  Code as CodeText,
  DescriptionList,
  notify,
  PageHeader,
  Panel,
  PanelBody,
  PanelHeader,
  PasswordInput,
} from '@vietstar/ui'
import { useCurrentUser } from '../auth/current-user-context'
import { ErrorAlert } from '../components/error-alert'
import { FormField } from '../components/form-field'
import { DateTime } from '../components/date-time'
import { EffectivePermissionsTable, StatusBadge } from '../components/identity-labels'
import { confirmPasswordError, newPasswordError, PASSWORD_MAX_LENGTH } from '../lib/validation'

export function ProfilePage(): JSX.Element {
  const { user, permissions } = useCurrentUser()
  const name = user.displayName || user.username

  return (
    <>
      <PageHeader title="Hồ sơ của tôi" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <PanelHeader title="Thông tin tài khoản" />
          <PanelBody className="space-y-5">
            <div className="flex items-center gap-3">
              <Avatar name={name} className="size-10" />
              <div className="min-w-0">
                <p className="truncate text-headline-sm text-foreground">{name}</p>
                <p className="truncate text-body-md text-muted">{user.email}</p>
              </div>
            </div>
            <DescriptionList
              className="lg:grid-cols-2"
              items={[
                { term: 'Tên đăng nhập', detail: <CodeText>{user.username}</CodeText> },
                { term: 'Email', detail: <CodeText>{user.email}</CodeText> },
                { term: 'Trạng thái', detail: <StatusBadge status={user.status} /> },
                { term: 'Ngày tạo', detail: <DateTime value={user.createdAt} /> },
              ]}
            />
          </PanelBody>
        </Panel>
        <ChangePasswordPanel />
        <Panel className="lg:col-span-2">
          <PanelHeader title="Quyền hiệu lực" description="Tổng hợp quyền từ các vai trò và quyền cấp trực tiếp còn hiệu lực." />
          <EffectivePermissionsTable
            permissions={permissions}
            emptyText="Người dùng chưa có quyền nào."
            className="rounded-none border-0"
          />
        </Panel>
      </div>
    </>
  )
}

function ChangePasswordPanel() {
  // The CSRF interceptor stores the rotated token from ChangePasswordResponse.
  const change = useMutation(AuthService.method.changePassword)
  const labels = { show: 'Hiện mật khẩu', hide: 'Ẩn mật khẩu' }

  const form = useForm({
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
    onSubmit: async ({ value, formApi }) => {
      try {
        await change.mutateAsync({ currentPassword: value.currentPassword, newPassword: value.newPassword })
      } catch {
        formApi.setFieldValue('currentPassword', '')
        return
      }
      formApi.reset()
      notify.success('Đã đổi mật khẩu thành công.')
    },
  })

  return (
    <Panel>
      <PanelHeader title="Đổi mật khẩu" description="Sau khi đổi mật khẩu, các phiên đăng nhập khác có thể bị đăng xuất." />
      <PanelBody>
        <form
          noValidate
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            void form.handleSubmit()
          }}
        >
          {change.error && (
            <ErrorAlert
              error={change.error}
              overrides={{
                [Code.Unauthenticated]: 'Mật khẩu hiện tại không đúng.',
                [Code.PermissionDenied]: 'Mật khẩu hiện tại không đúng.',
              }}
            />
          )}
          <form.Field name="currentPassword" validators={{ onBlur: ({ value }) => (value ? undefined : 'Vui lòng nhập trường này.') }}>
            {(field) => (
              <FormField id="cp-current" label="Mật khẩu hiện tại" required errors={field.state.meta.errors}>
                <PasswordInput
                  id="cp-current"
                  autoComplete="current-password"
                  maxLength={1024}
                  labels={labels}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                  onBlur={field.handleBlur}
                />
              </FormField>
            )}
          </form.Field>
          <form.Field name="newPassword" validators={{ onBlur: ({ value }) => newPasswordError(value) }}>
            {(field) => (
              <FormField
                id="cp-new"
                label="Mật khẩu mới"
                required
                hint="Từ 12 đến 128 ký tự. Nên dùng một cụm từ dài, dễ nhớ."
                errors={field.state.meta.errors}
              >
                <PasswordInput
                  id="cp-new"
                  autoComplete="new-password"
                  maxLength={PASSWORD_MAX_LENGTH}
                  labels={labels}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                  onBlur={field.handleBlur}
                />
              </FormField>
            )}
          </form.Field>
          <form.Field
            name="confirmPassword"
            validators={{
              onBlur: ({ value, fieldApi }) => confirmPasswordError(value, fieldApi.form.getFieldValue('newPassword')),
            }}
          >
            {(field) => (
              <FormField id="cp-confirm" label="Nhập lại mật khẩu mới" required errors={field.state.meta.errors}>
                <PasswordInput
                  id="cp-confirm"
                  autoComplete="new-password"
                  maxLength={PASSWORD_MAX_LENGTH}
                  labels={labels}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                  onBlur={field.handleBlur}
                />
              </FormField>
            )}
          </form.Field>
          <div className="flex justify-end">
            <form.Subscribe selector={(s) => s.isSubmitting}>
              {(isSubmitting) => (
                <Button type="submit" loading={isSubmitting}>
                  {isSubmitting ? 'Đang lưu…' : 'Đổi mật khẩu'}
                </Button>
              )}
            </form.Subscribe>
          </div>
        </form>
      </PanelBody>
    </Panel>
  )
}
