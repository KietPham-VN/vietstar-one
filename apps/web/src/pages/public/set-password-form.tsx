import { useForm } from '@tanstack/react-form'
import { Button, PasswordInput } from '@vietstar/ui'
import { FormField } from '../../components/form-field'
import { confirmPasswordError, newPasswordError, PASSWORD_MAX_LENGTH } from '../../lib/validation'

export interface SetPasswordFormProps {
  idPrefix: string
  submitLabel: string
  onSubmit: (newPassword: string) => Promise<void>
}

/** New password + confirmation, shared by account activation and password reset. */
export function SetPasswordForm({ idPrefix, submitLabel, onSubmit }: SetPasswordFormProps) {
  const form = useForm({
    defaultValues: { newPassword: '', confirmPassword: '' },
    onSubmit: async ({ value }) => onSubmit(value.newPassword),
  })
  const labels = { show: 'Hiện mật khẩu', hide: 'Ẩn mật khẩu' }
  const newId = `${idPrefix}-new-password`
  const confirmId = `${idPrefix}-confirm-password`

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit()
      }}
    >
      <form.Field name="newPassword" validators={{ onBlur: ({ value }) => newPasswordError(value) }}>
        {(field) => (
          <FormField
            id={newId}
            label="Mật khẩu mới"
            required
            hint="Từ 12 đến 128 ký tự. Nên dùng một cụm từ dài, dễ nhớ."
            errors={field.state.meta.errors}
          >
            <PasswordInput
              id={newId}
              labels={labels}
              autoComplete="new-password"
              maxLength={PASSWORD_MAX_LENGTH}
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
          <FormField id={confirmId} label="Nhập lại mật khẩu mới" required errors={field.state.meta.errors}>
            <PasswordInput
              id={confirmId}
              labels={labels}
              autoComplete="new-password"
              maxLength={PASSWORD_MAX_LENGTH}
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
            {isSubmitting ? 'Đang xử lý…' : submitLabel}
          </Button>
        )}
      </form.Subscribe>
    </form>
  )
}
