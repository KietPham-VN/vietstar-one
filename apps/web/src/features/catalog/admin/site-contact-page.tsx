import type { JSX } from 'react'
import { useMutation, useQuery } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import type { SiteContact } from '@vietstar/api-client/catalog'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { SiteSettingsService } from '@vietstar/api-client/catalog/site'
import { Button, Input, notify, PageHeader, Panel, PanelBody, PanelHeader, Textarea } from '@vietstar/ui'
import { ChangedElsewhereAlert } from '../../../components/changed-elsewhere'
import { useEditBaseline } from '../../../lib/edit-baseline'
import { ErrorAlert } from '../../../components/error-alert'
import { FormField } from '../../../components/form-field'
import { QueryState } from '../../../components/states'
import { formatTimestamp } from '../../../lib/format'
import { invalidateServices } from '../../../lib/invalidate'
import { isContactEmail, isContactPhone, isMapUrl } from '../../../lib/validation'

export function SiteContactPage(): JSX.Element {
  const query = useQuery(PublicCatalogService.method.getSiteContact, {})
  const contact = query.data?.contact
  return (
    <div className="max-w-3xl">
      <PageHeader
        title="Thông tin liên hệ"
        description="Thông tin hiển thị ở trang Liên hệ và chân trang của website công khai. Trường để trống sẽ không hiển thị."
      />
      <QueryState query={query}>{contact && <ContactForm contact={contact} />}</QueryState>
    </div>
  )
}

function ContactForm({ contact }: { contact: SiteContact }) {
  const queryClient = useQueryClient()
  const save = useMutation(SiteSettingsService.method.updateSiteContact)
  const max =
    (limit: number) =>
    ({ value }: { value: string }) =>
      [...value.trim()].length > limit ? `Tối đa ${limit} ký tự.` : undefined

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
        notify.success('Đã lưu thông tin liên hệ.')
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
        title="Thông tin liên hệ"
        description={`${'Cập nhật lần cuối'}: ${contact.updatedAt ? formatTimestamp(contact.updatedAt) : 'Chưa được thiết lập'}`}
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
                <FormField id="site-company" label="Tên đơn vị" errors={field.state.meta.errors} className="sm:col-span-2">
                  <Input
                    id="site-company"
                    maxLength={200}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                  />
                </FormField>
              )}
            </form.Field>
            <form.Field
              name="phone"
              validators={{
                onBlur: ({ value }) =>
                  isContactPhone(value) ? max(40)({ value }) : 'Nhập 8–15 chữ số; có thể dùng khoảng trắng và các ký tự + ( ) . -',
              }}
            >
              {(field) => (
                <FormField id="site-phone" label="Điện thoại" errors={field.state.meta.errors}>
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
              validators={{
                onBlur: ({ value }) =>
                  isContactPhone(value) ? max(40)({ value }) : 'Nhập 8–15 chữ số; có thể dùng khoảng trắng và các ký tự + ( ) . -',
              }}
            >
              {(field) => (
                <FormField
                  id="site-zalo"
                  label="Số Zalo"
                  hint="Số điện thoại đã đăng ký Zalo. Website hiển thị nút “Nhắn Zalo” khi có số này."
                  errors={field.state.meta.errors}
                >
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
            <form.Field
              name="email"
              validators={{ onBlur: ({ value }) => (isContactEmail(value) ? undefined : 'Địa chỉ email không hợp lệ.') }}
            >
              {(field) => (
                <FormField id="site-email" label="Email" errors={field.state.meta.errors}>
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
                <FormField id="site-address" label="Địa chỉ" errors={field.state.meta.errors} className="sm:col-span-2">
                  <Textarea
                    id="site-address"
                    rows={3}
                    maxLength={500}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                  />
                </FormField>
              )}
            </form.Field>
            <form.Field name="businessHours" validators={{ onBlur: max(200) }}>
              {(field) => (
                <FormField id="site-hours" label="Giờ làm việc" errors={field.state.meta.errors} className="sm:col-span-2">
                  <Textarea
                    id="site-hours"
                    rows={2}
                    maxLength={200}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                  />
                </FormField>
              )}
            </form.Field>
            <form.Field
              name="mapUrl"
              validators={{
                onBlur: ({ value }) => {
                  const url = value.trim()
                  if (url && !url.startsWith('https://')) return 'Liên kết phải bắt đầu bằng https:// và không chứa khoảng trắng.'
                  return (
                    max(500)({ value }) ?? (isMapUrl(value) ? undefined : 'Liên kết phải bắt đầu bằng https:// và không chứa khoảng trắng.')
                  )
                },
              }}
            >
              {(field) => (
                <FormField
                  id="site-map"
                  label="Liên kết bản đồ"
                  hint="Đường dẫn https:// tới bản đồ, ví dụ Google Maps."
                  errors={field.state.meta.errors}
                  className="sm:col-span-2"
                >
                  <Input
                    id="site-map"
                    type="url"
                    maxLength={500}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                  />
                </FormField>
              )}
            </form.Field>
          </div>
          <form.Subscribe selector={(state) => state.isSubmitting}>
            {(submitting) => (
              <Button type="submit" loading={submitting}>
                {submitting ? 'Đang lưu…' : 'Lưu'}
              </Button>
            )}
          </form.Subscribe>
        </PanelBody>
      </form>
    </Panel>
  )
}
