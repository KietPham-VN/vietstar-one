import { useForm } from '@tanstack/react-form'
import { Link, useNavigate } from '@tanstack/react-router'
import { Button, buttonClasses, FilterSelect, FilterToolbar, SearchInput } from '@vietstar/ui'
import { Search, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { CATEGORY_LIST, type CategoryCode, STATUS_LIST, type StatusCode } from '../../../lib/catalog'

export function ProductFilters({ q, status, category, summary }: { q: string; status?: StatusCode; category?: CategoryCode; summary?: string }) {
  const { t } = useTranslation()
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
              label={t('catalog.list.searchLabel')}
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
              label={t('catalog.list.statusFilter')}
              allLabel={`${t('catalog.fields.status')}: ${t('common.all')}`}
              options={STATUS_LIST.map((code) => ({ value: code, label: t(`catalog.status.${code}`) }))}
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
              label={t('catalog.list.categoryFilter')}
              allLabel={`${t('catalog.fields.category')}: ${t('common.all')}`}
              options={CATEGORY_LIST.map((code) => ({ value: code, label: t(`catalog.category.${code}`) }))}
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
          {t('common.search')}
        </Button>
        {(q || status || category) && (
          <Link to="/admin/products" search={{}} className={buttonClasses('ghost')}>
            <X aria-hidden />
            {t('common.clear')}
          </Link>
        )}
      </FilterToolbar>
    </form>
  )
}
