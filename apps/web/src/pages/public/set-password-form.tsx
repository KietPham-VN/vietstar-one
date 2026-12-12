import { useForm } from '@tanstack/react-form'
import { useTranslation } from 'react-i18next'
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
  const { t } = useTranslation()
  const form = useForm({
    defaultValues: { newPassword: '', confirmPassword: '' },
    onSubmit: async ({ value }) => onSubmit(value.newPassword),
  })
  const labels = { show: t('ui.password.show'), hide: t('ui.password.hide') }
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
      <form.Field name="newPassword" validators={{ onBlur: ({ value }) => newPasswordError(value, t) }}>
        {(field) => (
          <FormField id={newId} label={t('auth.newPassword')} required hint={t('validation.passwordHint')} errors={field.state.meta.errors}>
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
          onBlur: ({ value, fieldApi }) => confirmPasswordError(value, fieldApi.form.getFieldValue('newPassword'), t),
        }}
      >
        {(field) => (
          <FormField id={confirmId} label={t('auth.confirmPassword')} required errors={field.state.meta.errors}>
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
            {isSubmitting ? t('auth.submitting') : submitLabel}
          </Button>
        )}
      </form.Subscribe>
    </form>
  )
}
