import { CATEGORY_LABELS, CONDITION_LABELS } from '../../../lib/catalog-labels'
import { useForm } from '@tanstack/react-form'
import { Button, Input, NativeSelect, Panel, PanelBody, PanelHeader, Textarea } from '@vietstar/ui'
import { Plus, Trash2 } from 'lucide-react'
import { type ReactNode, useRef } from 'react'
import { useEditBaseline } from '../../../lib/edit-baseline'
import { ChangedElsewhereAlert } from '../../../components/changed-elsewhere'
import { CATEGORY_LIST, type CategoryCode, CONDITION_LIST, type ConditionCode, slugify } from '../../../lib/catalog'
import { MAX_SPECIFICATIONS, type ProductFormValues } from './product-form-values'
import { FormField } from '../../../components/form-field'
import { choiceError, lengthError, PRODUCT_LIMITS, priceError, slugError, specificationsError } from './product-validation'

/** Product details form, validated with the server's rules (product-validation.ts). */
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
        <PanelHeader title="Thông tin" />
        <PanelBody className="space-y-4">
          <fieldset disabled={disabled} className="grid gap-4 sm:grid-cols-2">
            <form.Field name="name" validators={{ onBlur: ({ value }) => lengthError(value, PRODUCT_LIMITS.name, true) }}>
              {(field) => (
                <FormField id="product-name" label="Tên sản phẩm" required errors={field.state.meta.errors}>
                  <Input
                    id="product-name"
                    maxLength={PRODUCT_LIMITS.name}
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
            <form.Field name="slug" validators={{ onBlur: ({ value }) => slugError(value) }}>
              {(field) => (
                <FormField
                  id="product-slug"
                  label="Đường dẫn (slug)"
                  required
                  hint="Chữ thường không dấu, số và dấu gạch ngang. Ví dụ: may-pha-la-marzocco-linea-mini"
                  errors={field.state.meta.errors}
                >
                  <Input
                    id="product-slug"
                    className="font-mono"
                    maxLength={PRODUCT_LIMITS.slug}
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
            <form.Field name="brand" validators={{ onBlur: ({ value }) => lengthError(value, PRODUCT_LIMITS.brand) }}>
              {(field) => (
                <FormField id="product-brand" label="Thương hiệu" errors={field.state.meta.errors}>
                  <Input
                    id="product-brand"
                    maxLength={PRODUCT_LIMITS.brand}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                  />
                </FormField>
              )}
            </form.Field>
            <form.Field name="model" validators={{ onBlur: ({ value }) => lengthError(value, PRODUCT_LIMITS.model) }}>
              {(field) => (
                <FormField id="product-model" label="Model" errors={field.state.meta.errors}>
                  <Input
                    id="product-model"
                    maxLength={PRODUCT_LIMITS.model}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                  />
                </FormField>
              )}
            </form.Field>
            <form.Field name="category" validators={{ onSubmit: ({ value }) => choiceError(value) }}>
              {(field) => (
                <FormField id="product-category" label="Nhóm sản phẩm" required errors={field.state.meta.errors}>
                  <NativeSelect
                    id="product-category"
                    value={field.state.value}
                    onChange={(e) => field.handleChange(e.target.value as CategoryCode | '')}
                  >
                    <option value="">Chọn…</option>
                    {CATEGORY_LIST.map((code) => (
                      <option key={code} value={code}>
                        {CATEGORY_LABELS[code]}
                      </option>
                    ))}
                  </NativeSelect>
                </FormField>
              )}
            </form.Field>
            <form.Field name="condition" validators={{ onSubmit: ({ value }) => choiceError(value) }}>
              {(field) => (
                <FormField id="product-condition" label="Tình trạng" required errors={field.state.meta.errors}>
                  <NativeSelect
                    id="product-condition"
                    value={field.state.value}
                    onChange={(e) => field.handleChange(e.target.value as ConditionCode | '')}
                  >
                    <option value="">Chọn…</option>
                    {CONDITION_LIST.map((code) => (
                      <option key={code} value={code}>
                        {CONDITION_LABELS[code]}
                      </option>
                    ))}
                  </NativeSelect>
                </FormField>
              )}
            </form.Field>
            <form.Field name="price" validators={{ onBlur: ({ value }) => priceError(value) }}>
              {(field) => (
                <FormField
                  id="product-price"
                  label="Giá tham khảo (VND)"
                  hint="Để trống để hiển thị “Liên hệ báo giá”."
                  errors={field.state.meta.errors}
                >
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
            <form.Field name="summary" validators={{ onBlur: ({ value }) => lengthError(value, PRODUCT_LIMITS.summary) }}>
              {(field) => (
                <FormField
                  id="product-summary"
                  label="Tóm tắt"
                  hint="Hiển thị trong danh mục, tối đa 300 ký tự."
                  errors={field.state.meta.errors}
                  className="sm:col-span-2"
                >
                  <Textarea
                    id="product-summary"
                    rows={2}
                    maxLength={PRODUCT_LIMITS.summary}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                  />
                </FormField>
              )}
            </form.Field>
            <form.Field name="description" validators={{ onBlur: ({ value }) => lengthError(value, PRODUCT_LIMITS.description) }}>
              {(field) => (
                <FormField
                  id="product-description"
                  label="Mô tả chi tiết"
                  hint="Văn bản thuần; để một dòng trống giữa các đoạn."
                  errors={field.state.meta.errors}
                  className="sm:col-span-2"
                >
                  <Textarea
                    id="product-description"
                    rows={8}
                    maxLength={PRODUCT_LIMITS.description}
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
        <PanelHeader title="Thông số kỹ thuật" />
        <PanelBody>
          <form.Field name="specifications" mode="array" validators={{ onSubmit: ({ value }) => specificationsError(value) }}>
            {(field) => (
              <fieldset disabled={disabled} className="space-y-3">
                <legend className="sr-only">Thông số kỹ thuật</legend>
                {field.state.value.length === 0 && <p className="text-body-md text-muted">Chưa có thông số nào.</p>}
                {field.state.value.map((_, index) => (
                  <div key={index} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] items-end gap-2">
                    <form.Field name={`specifications[${index}].label`}>
                      {(sub) => (
                        <FormField id={`spec-label-${index}`} label={`${'Thông số'} ${index + 1}`}>
                          <Input
                            id={`spec-label-${index}`}
                            maxLength={PRODUCT_LIMITS.specLabel}
                            value={sub.state.value}
                            onChange={(e) => sub.handleChange(e.target.value)}
                          />
                        </FormField>
                      )}
                    </form.Field>
                    <form.Field name={`specifications[${index}].value`}>
                      {(sub) => (
                        <FormField id={`spec-value-${index}`} label="Giá trị">
                          <Input
                            id={`spec-value-${index}`}
                            maxLength={PRODUCT_LIMITS.specValue}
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
                      aria-label={`Xóa thông số ${index + 1}`}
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
                    Thêm thông số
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
