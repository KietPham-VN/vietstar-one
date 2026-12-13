import { useMutation } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import type { User } from '@vietstar/api-client/identity'
import { UserService } from '@vietstar/api-client/identity/users'
import { Button, Input, notify, PanelBody } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { ChangedElsewhereAlert } from '../../../../components/changed-elsewhere'
import { useEditBaseline } from '../../../../lib/edit-baseline'
import { ErrorAlert } from '../../../../components/error-alert'
import { FormField } from '../../../../components/form-field'
import { emailError, requiredError } from '../../../../lib/validation'
import { useRefreshAccess } from './use-refresh-access'

export function UserEditForm({ user, readOnly }: { user: User; readOnly: boolean }) {
  const { t } = useTranslation()
  const refresh = useRefreshAccess()
  const update = useMutation(UserService.method.updateUser)

  const saved = { email: user.email, displayName: user.displayName }
  const form = useForm({
    defaultValues: saved,
    onSubmitMeta: { expectedVersion: 0n },
    onSubmit: async ({ value, meta }) => {
      try {
        // Optimistic concurrency: the server rejects the update with Aborted if
        // the user changed since these edits began (see useEditBaseline).
        await update.mutateAsync({
          userId: user.id,
          expectedVersion: meta.expectedVersion,
          email: value.email.trim().toLowerCase(),
          displayName: value.displayName.trim(),
        })
      } catch {
        return
      }
      notify.success(t('users.detail.saved'))
      await refresh()
    },
  })

  const baseline = useEditBaseline(form, saved, user.version)

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit({ expectedVersion: baseline.version })
      }}
    >
      <PanelBody className="grid gap-4 sm:grid-cols-2">
        {baseline.changedElsewhere && <ChangedElsewhereAlert baseline={baseline} className="sm:col-span-2" />}
        {update.error && (
          <div className="sm:col-span-2">
            <ErrorAlert error={update.error} />
          </div>
        )}
        <form.Field name="displayName" validators={{ onBlur: ({ value }) => requiredError(value, t) }}>
          {(field) => (
            <FormField id="edit-display-name" label={t('fields.displayName')} required={!readOnly} errors={field.state.meta.errors}>
              <Input
                id="edit-display-name"
                readOnly={readOnly}
                value={field.state.value}
                onChange={(e) => field.handleChange(e.target.value)}
                onBlur={field.handleBlur}
              />
            </FormField>
          )}
        </form.Field>
        <form.Field name="email" validators={{ onBlur: ({ value }) => emailError(value, t) }}>
          {(field) => (
            <FormField id="edit-email" label={t('fields.email')} required={!readOnly} errors={field.state.meta.errors}>
              <Input
                id="edit-email"
                type="email"
                readOnly={readOnly}
                value={field.state.value}
                onChange={(e) => field.handleChange(e.target.value)}
                onBlur={field.handleBlur}
              />
            </FormField>
          )}
        </form.Field>
      </PanelBody>
      {!readOnly && (
        <div className="flex justify-end border-t border-border px-4 py-3">
          <form.Subscribe selector={(s) => [s.isSubmitting, s.isDirty] as const}>
            {([isSubmitting, isDirty]) => (
              <Button type="submit" loading={isSubmitting} disabled={!isDirty}>
                {t('common.save')}
              </Button>
            )}
          </form.Subscribe>
        </div>
      )}
    </form>
  )
}
