import type { JSX } from 'react'
import { useMutation, useQuery } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import type { SiteContact } from '@vietstar/api-client/catalog'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { SiteSettingsService } from '@vietstar/api-client/catalog/site'
import { Button, Input, notify, PageHeader, Panel, PanelBody, PanelHeader, Textarea } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { ChangedElsewhereAlert } from '../../../components/changed-elsewhere'
import { useEditBaseline } from '../../../lib/edit-baseline'
import { ErrorAlert } from '../../../components/error-alert'
import { FormField } from '../../../components/form-field'
import { QueryState } from '../../../components/states'
import { formatTimestamp } from '../../../lib/format'
import { invalidateServices } from '../../../lib/invalidate'
import { isContactEmail, isMapUrl } from '../../../lib/validation'

export function SiteContactPage(): JSX.Element {
  const { t } = useTranslation()
  const query = useQuery(PublicCatalogService.method.getSiteContact, {})
  const contact = query.data?.contact
  return (
    <div className="max-w-3xl">
      <PageHeader title={t('catalog.site.title')} description={t('catalog.site.description')} />
      <QueryState query={query}>{contact && <ContactForm contact={contact} />}</QueryState>
    </div>
  )
}

const PHONE = /^[\d +().-]*$/

/** Mirrors the server: digits with + ( ) . - and spaces, 8 to 15 digits. */
function phoneValid(value: string): boolean {
  const phone = value.trim()
  if (!phone) return true
  const digits = phone.replace(/\D/g, '').length
  return PHONE.test(phone) && digits >= 8 && digits <= 15
}

function ContactForm({ contact }: { contact: SiteContact }) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const save = useMutation(SiteSettingsService.method.updateSiteContact)
  const max = (limit: number) => ({ value }: { value: string }) =>
    [...value.trim()].length > limit ? t('catalog.validation.tooLong', { max: limit }) : undefined

  const saved = {
    companyName: contact.companyName,
    phone: contact.phone,
    email: contact.email,
    address: contact.address,
    businessHours: contact.businessHours,
    mapUrl: contact.mapUrl,
    zaloPhone: contact.zaloPhone,
  }
  const form = useForm({
    defaultValues: saved,
    onSubmitMeta: { expectedVersion: 0n },
    onSubmit: async ({ value, meta }) => {
      try {
        await save.mutateAsync({
          expectedVersion: meta.expectedVersion,
          companyName: value.companyName.trim(),
          phone: value.phone.trim(),
          email: value.email.trim().toLowerCase(),
          address: value.address.trim(),
          businessHours: value.businessHours.trim(),
          mapUrl: value.mapUrl.trim(),
          zaloPhone: value.zaloPhone.trim(),
        })
        notify.success(t('catalog.site.saved'))
        await invalidateServices(queryClient, PublicCatalogService)
      } catch {
        // Shown above the form.
      }
    },
  })

  const baseline = useEditBaseline(form, saved, contact.version)

  return (
    <Panel>
      <PanelHeader
        title={t('catalog.site.title')}
        description={`${t('catalog.site.lastUpdated')}: ${contact.updatedAt ? formatTimestamp(contact.updatedAt, i18n.language) : t('catalog.site.never')}`}
      />
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void form.handleSubmit({ expectedVersion: baseline.version })
        }}
      >
        <PanelBody className="space-y-4">
          <ChangedElsewhereAlert baseline={baseline} />
          {save.error && <ErrorAlert error={save.error} />}
          <div className="grid gap-4 sm:grid-cols-2">
            <form.Field name="companyName" validators={{ onBlur: max(200) }}>
              {(field) => (
                <FormField id="site-company" label={t('catalog.site.companyName')} errors={field.state.meta.errors} className="sm:col-span-2">
                  <Input id="site-company" maxLength={200} value={field.state.value} onBlur={field.handleBlur} onChange={(e) => field.handleChange(e.target.value)} />
                </FormField>
              )}
            </form.Field>
            <form.Field
              name="phone"
              validators={{ onBlur: ({ value }) => (phoneValid(value) ? max(40)({ value }) : t('catalog.site.phoneInvalid')) }}
            >
              {(field) => (
                <FormField id="site-phone" label={t('catalog.site.phone')} errors={field.state.meta.errors}>
                  <Input
                    id="site-phone"
                    type="tel"
                    autoComplete="off"
                    className="tabular-nums"
                    maxLength={40}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                  />
                </FormField>
              )}
            </form.Field>
            <form.Field
              name="zaloPhone"
              validators={{ onBlur: ({ value }) => (phoneValid(value) ? max(40)({ value }) : t('catalog.site.phoneInvalid')) }}
            >
              {(field) => (
                <FormField id="site-zalo" label={t('catalog.site.zaloPhone')} hint={t('catalog.site.zaloPhoneHint')} errors={field.state.meta.errors}>
                  <Input
                    id="site-zalo"
                    type="tel"
                    autoComplete="off"
                    className="tabular-nums"
                    maxLength={40}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                  />
                </FormField>
              )}
            </form.Field>
            <form.Field name="email" validators={{ onBlur: ({ value }) => (isContactEmail(value) ? undefined : t('validation.email')) }}>
              {(field) => (
                <FormField id="site-email" label={t('catalog.site.email')} errors={field.state.meta.errors}>
                  <Input
                    id="site-email"
                    type="email"
                    autoComplete="off"
                    maxLength={254}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                  />
                </FormField>
              )}
            </form.Field>
            <form.Field name="address" validators={{ onBlur: max(500) }}>
              {(field) => (
                <FormField id="site-address" label={t('catalog.site.address')} errors={field.state.meta.errors} className="sm:col-span-2">
                  <Textarea id="site-address" rows={3} maxLength={500} value={field.state.value} onBlur={field.handleBlur} onChange={(e) => field.handleChange(e.target.value)} />
                </FormField>
              )}
            </form.Field>
            <form.Field name="businessHours" validators={{ onBlur: max(200) }}>
              {(field) => (
                <FormField id="site-hours" label={t('catalog.site.businessHours')} errors={field.state.meta.errors} className="sm:col-span-2">
                  <Textarea id="site-hours" rows={2} maxLength={200} value={field.state.value} onBlur={field.handleBlur} onChange={(e) => field.handleChange(e.target.value)} />
                </FormField>
              )}
            </form.Field>
            <form.Field
              name="mapUrl"
              validators={{
                onBlur: ({ value }) => {
                  const url = value.trim()
                  if (url && !url.startsWith('https://')) return t('catalog.site.mapUrlInvalid')
                  return max(500)({ value }) ?? (isMapUrl(value) ? undefined : t('catalog.site.mapUrlInvalid'))
                },
              }}
            >
              {(field) => (
                <FormField id="site-map" label={t('catalog.site.mapUrl')} hint={t('catalog.site.mapUrlHint')} errors={field.state.meta.errors} className="sm:col-span-2">
                  <Input id="site-map" type="url" maxLength={500} value={field.state.value} onBlur={field.handleBlur} onChange={(e) => field.handleChange(e.target.value)} />
                </FormField>
              )}
            </form.Field>
          </div>
          <form.Subscribe selector={(state) => state.isSubmitting}>
            {(submitting) => (
              <Button type="submit" loading={submitting}>
                {submitting ? t('common.saving') : t('common.save')}
              </Button>
            )}
          </form.Subscribe>
        </PanelBody>
      </form>
    </Panel>
  )
}
