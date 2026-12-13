import { PRODUCT_STATUS_LABELS, CATEGORY_LABELS } from '../../../lib/catalog-labels'
import { useForm } from '@tanstack/react-form'
import { Link, useNavigate } from '@tanstack/react-router'
import { Button, buttonClasses, FilterSelect, FilterToolbar, SearchInput } from '@vietstar/ui'
import { Search, X } from 'lucide-react'
import { CATEGORY_LIST, type CategoryCode, STATUS_LIST, type StatusCode } from '../../../lib/catalog'

export function ProductFilters({
  q,
  status,
  category,
  summary,
}: {
  q: string
  status?: StatusCode
  category?: CategoryCode
  summary?: string
}) {
  const navigate = useNavigate()
  const form = useForm({
    defaultValues: { q, status: status ?? '', category: category ?? '' },
    onSubmit: async ({ value }) => {
      await navigate({
        to: '/admin/products',
        search: {
          q: value.q.trim() || undefined,
          status: (value.status || undefined) as StatusCode | undefined,
          category: (value.category || undefined) as CategoryCode | undefined,
        },
      })
    },
  })

  return (
    <form
      role="search"
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit()
      }}
    >
      <FilterToolbar summary={summary}>
        <form.Field name="q">
          {(field) => (
            <SearchInput
              id="products-search"
              label="Tìm theo tên, thương hiệu, model hoặc slug"
              maxLength={100}
              value={field.state.value}
              onChange={(e) => field.handleChange(e.target.value)}
            />
          )}
        </form.Field>
        <form.Field name="status">
          {(field) => (
            <FilterSelect
              id="products-status"
              label="Lọc theo trạng thái"
              allLabel={`${'Trạng thái'}: ${'Tất cả'}`}
              options={STATUS_LIST.map((code) => ({ value: code, label: PRODUCT_STATUS_LABELS[code] }))}
              className="w-44"
              value={field.state.value}
              onChange={(value) => {
                field.handleChange(value)
                void form.handleSubmit()
              }}
            />
          )}
        </form.Field>
        <form.Field name="category">
          {(field) => (
            <FilterSelect
              id="products-category"
              label="Lọc theo nhóm"
              allLabel={`${'Nhóm sản phẩm'}: ${'Tất cả'}`}
              options={CATEGORY_LIST.map((code) => ({ value: code, label: CATEGORY_LABELS[code] }))}
              className="w-52"
              value={field.state.value}
              onChange={(value) => {
                field.handleChange(value)
                void form.handleSubmit()
              }}
            />
          )}
        </form.Field>
        <Button type="submit" variant="secondary">
          <Search aria-hidden />
          Tìm kiếm
        </Button>
        {(q || status || category) && (
          <Link to="/admin/products" search={{}} className={buttonClasses('ghost')}>
            <X aria-hidden />
            Xóa bộ lọc
          </Link>
        )}
      </FilterToolbar>
    </form>
  )
}
