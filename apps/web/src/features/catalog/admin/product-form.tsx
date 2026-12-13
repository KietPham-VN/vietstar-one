import { useForm } from '@tanstack/react-form'
import { Button, Input, NativeSelect, Panel, PanelBody, PanelHeader, Textarea } from '@vietstar/ui'
import { Plus, Trash2 } from 'lucide-react'
import { type ReactNode, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useEditBaseline } from '../../../lib/edit-baseline'
import { ChangedElsewhereAlert } from '../../../components/changed-elsewhere'
import type { TFunction } from 'i18next'
import { CATEGORY_LIST, type CategoryCode, CONDITION_LIST, type ConditionCode, parsePrice, SLUG_PATTERN, slugify } from '../../../lib/catalog'
import { MAX_SPECIFICATIONS, type ProductFormValues } from './product-form-values'
import { FormField } from '../../../components/form-field'

function lengthError(value: string, max: number, t: TFunction, required = false): string | undefined {
  const trimmed = value.trim()
  if (required && !trimmed) return t('validation.required')
  return [...trimmed].length > max ? t('catalog.validation.tooLong', { max }) : undefined
}

/**
 * Product details form. Validation mirrors the server's rules for quick
 * feedback; the server remains the authority.
 */
export function ProductForm({
  initial,
  autoSlug,
  disabled,
  error,
  submitLabel,
  submittingLabel,
  onSubmit,
  footer,
  version,
}: {
  initial: ProductFormValues
  /** Fill the slug from the name until the slug is edited (new products). */
  autoSlug?: boolean
  disabled?: boolean
  error?: ReactNode
  submitLabel: string
  submittingLabel: string
  /** Receives the version the edits are based on (see useEditBaseline). */
  onSubmit: (values: ProductFormValues, expectedVersion: bigint) => Promise<void>
  footer?: ReactNode
  /** Version of the product being edited; omitted for a new product. */
  version?: bigint
}) {
  const { t } = useTranslation()
  const slugEdited = useRef(!autoSlug)
  const form = useForm({
    defaultValues: initial,
    onSubmitMeta: { expectedVersion: 0n },
    onSubmit: ({ value, meta }) => onSubmit(value, meta.expectedVersion),
  })
  const baseline = useEditBaseline(form, initial, version ?? 0n)

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit({ expectedVersion: baseline.version })
      }}
      className="space-y-4"
    >
      {error}
      <ChangedElsewhereAlert baseline={baseline} />
      <Panel>
        <PanelHeader title={t('catalog.editor.tabDetails')} />
        <PanelBody className="space-y-4">
          <fieldset disabled={disabled} className="grid gap-4 sm:grid-cols-2">
            <form.Field name="name" validators={{ onBlur: ({ value }) => lengthError(value, 200, t, true) }}>
              {(field) => (
                <FormField id="product-name" label={t('catalog.fields.name')} required errors={field.state.meta.errors}>
                  <Input
                    id="product-name"
                    maxLength={200}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => {
                      field.handleChange(e.target.value)
                      if (!slugEdited.current) form.setFieldValue('slug', slugify(e.target.value))
                    }}
                  />
                </FormField>
              )}
            </form.Field>
            <form.Field
              name="slug"
              validators={{
                onBlur: ({ value }) => {
                  const slug = value.trim()
                  if (!slug) return t('validation.required')
                  return slug.length < 3 || slug.length > 120 || !SLUG_PATTERN.test(slug) ? t('catalog.validation.slug') : undefined
                },
              }}
            >
              {(field) => (
                <FormField
                  id="product-slug"
                  label={t('catalog.fields.slug')}
                  required
                  hint={t('catalog.fields.slugHint')}
                  errors={field.state.meta.errors}
                >
                  <Input
                    id="product-slug"
                    className="font-mono"
                    maxLength={120}
                    autoCapitalize="none"
                    spellCheck={false}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => {
                      slugEdited.current = true
                      field.handleChange(e.target.value)
                    }}
                  />
                </FormField>
              )}
            </form.Field>
            <form.Field name="brand" validators={{ onBlur: ({ value }) => lengthError(value, 100, t) }}>
              {(field) => (
                <FormField id="product-brand" label={t('catalog.fields.brand')} errors={field.state.meta.errors}>
                  <Input
                    id="product-brand"
                    maxLength={100}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                  />
                </FormField>
              )}
            </form.Field>
            <form.Field name="model" validators={{ onBlur: ({ value }) => lengthError(value, 100, t) }}>
              {(field) => (
                <FormField id="product-model" label={t('catalog.fields.model')} errors={field.state.meta.errors}>
                  <Input
                    id="product-model"
                    maxLength={100}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                  />
                </FormField>
              )}
            </form.Field>
            <form.Field name="category" validators={{ onSubmit: ({ value }) => (value ? undefined : t('validation.required')) }}>
              {(field) => (
                <FormField id="product-category" label={t('catalog.fields.category')} required errors={field.state.meta.errors}>
                  <NativeSelect
                    id="product-category"
                    value={field.state.value}
                    onChange={(e) => field.handleChange(e.target.value as CategoryCode | '')}
                  >
                    <option value="">{t('catalog.fields.choose')}</option>
                    {CATEGORY_LIST.map((code) => (
                      <option key={code} value={code}>
                        {t(`catalog.category.${code}`)}
                      </option>
                    ))}
                  </NativeSelect>
                </FormField>
              )}
            </form.Field>
            <form.Field name="condition" validators={{ onSubmit: ({ value }) => (value ? undefined : t('validation.required')) }}>
              {(field) => (
                <FormField id="product-condition" label={t('catalog.fields.condition')} required errors={field.state.meta.errors}>
                  <NativeSelect
                    id="product-condition"
                    value={field.state.value}
                    onChange={(e) => field.handleChange(e.target.value as ConditionCode | '')}
                  >
                    <option value="">{t('catalog.fields.choose')}</option>
                    {CONDITION_LIST.map((code) => (
                      <option key={code} value={code}>
                        {t(`catalog.condition.${code}`)}
                      </option>
                    ))}
                  </NativeSelect>
                </FormField>
              )}
            </form.Field>
            <form.Field
              name="price"
              validators={{ onBlur: ({ value }) => (parsePrice(value) === null ? t('catalog.validation.price') : undefined) }}
            >
              {(field) => (
                <FormField id="product-price" label={t('catalog.fields.price')} hint={t('catalog.fields.priceHint')} errors={field.state.meta.errors}>
                  <Input
                    id="product-price"
                    inputMode="numeric"
                    className="tabular-nums"
                    maxLength={20}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                  />
                </FormField>
              )}
            </form.Field>
            <form.Field name="summary" validators={{ onBlur: ({ value }) => lengthError(value, 300, t) }}>
              {(field) => (
                <FormField
                  id="product-summary"
                  label={t('catalog.fields.summary')}
                  hint={t('catalog.fields.summaryHint')}
                  errors={field.state.meta.errors}
                  className="sm:col-span-2"
                >
                  <Textarea
                    id="product-summary"
                    rows={2}
                    maxLength={300}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                  />
                </FormField>
              )}
            </form.Field>
            <form.Field name="description" validators={{ onBlur: ({ value }) => lengthError(value, 10_000, t) }}>
              {(field) => (
                <FormField
                  id="product-description"
                  label={t('catalog.fields.description')}
                  hint={t('catalog.fields.descriptionHint')}
                  errors={field.state.meta.errors}
                  className="sm:col-span-2"
                >
                  <Textarea
                    id="product-description"
                    rows={8}
                    maxLength={10_000}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                  />
                </FormField>
              )}
            </form.Field>
          </fieldset>
        </PanelBody>
      </Panel>

      <Panel>
        <PanelHeader title={t('catalog.fields.specifications')} />
        <PanelBody>
          <form.Field
            name="specifications"
            mode="array"
            validators={{
              onSubmit: ({ value }) =>
                value.some(({ label, value: v }) => Boolean(label.trim()) !== Boolean(v.trim()))
                  ? t('catalog.validation.specIncomplete')
                  : value.some(({ label, value: v }) => [...label.trim()].length > 80 || [...v.trim()].length > 300)
                    ? t('catalog.validation.tooLong', { max: 300 })
                    : undefined,
            }}
          >
            {(field) => (
              <fieldset disabled={disabled} className="space-y-3">
                <legend className="sr-only">{t('catalog.fields.specifications')}</legend>
                {field.state.value.length === 0 && <p className="text-body-md text-muted">{t('catalog.fields.noSpecs')}</p>}
                {field.state.value.map((_, index) => (
                  <div key={index} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] items-end gap-2">
                    <form.Field name={`specifications[${index}].label`}>
                      {(sub) => (
                        <FormField id={`spec-label-${index}`} label={`${t('catalog.fields.specLabel')} ${index + 1}`}>
                          <Input
                            id={`spec-label-${index}`}
                            maxLength={80}
                            value={sub.state.value}
                            onChange={(e) => sub.handleChange(e.target.value)}
                          />
                        </FormField>
                      )}
                    </form.Field>
                    <form.Field name={`specifications[${index}].value`}>
                      {(sub) => (
                        <FormField id={`spec-value-${index}`} label={t('catalog.fields.specValue')}>
                          <Input
                            id={`spec-value-${index}`}
                            maxLength={300}
                            value={sub.state.value}
                            onChange={(e) => sub.handleChange(e.target.value)}
                          />
                        </FormField>
                      )}
                    </form.Field>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-md"
                      aria-label={t('catalog.fields.removeSpec', { index: index + 1 })}
                      onClick={() => field.removeValue(index)}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  </div>
                ))}
                {field.state.meta.errors.length > 0 && (
                  <p role="alert" className="text-body-sm text-error">
                    {String(field.state.meta.errors[0])}
                  </p>
                )}
                {field.state.value.length < MAX_SPECIFICATIONS && (
                  <Button type="button" variant="secondary" size="sm" onClick={() => field.pushValue({ label: '', value: '' })}>
                    <Plus aria-hidden />
                    {t('catalog.fields.addSpec')}
                  </Button>
                )}
              </fieldset>
            )}
          </form.Field>
        </PanelBody>
      </Panel>

      {!disabled && (
        <div className="flex flex-wrap items-center gap-2">
          <form.Subscribe selector={(state) => state.isSubmitting}>
            {(submitting) => (
              <Button type="submit" loading={submitting}>
                {submitting ? submittingLabel : submitLabel}
              </Button>
            )}
          </form.Subscribe>
          {footer}
        </div>
      )}
    </form>
  )
}
