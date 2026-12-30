import type { MessageInitShape } from '@bufbuild/protobuf'
import { type Product, ProductCategory, ProductCondition } from '@vietstar/api-client/catalog'
import type { ProductFieldsSchema } from '@vietstar/api-client/catalog/products'
import {
  CATEGORY_CODES,
  type CategoryCode,
  CONDITION_CODES,
  type ConditionCode,
  categoryCode,
  conditionCode,
  parsePrice,
} from '../../../core/catalog/catalog'
import { formatVnd } from '../../../core/operations/values'

export const MAX_SPECIFICATIONS = 40

export interface ProductFormValues {
  name: string
  slug: string
  brand: string
  model: string
  category: CategoryCode | ''
  condition: ConditionCode | ''
  summary: string
  description: string
  price: string
  specifications: { label: string; value: string }[]
}

export const EMPTY_PRODUCT: ProductFormValues = {
  name: '',
  slug: '',
  brand: '',
  model: '',
  category: '',
  condition: '',
  summary: '',
  description: '',
  price: '',
  specifications: [],
}

export function productValues(product: Product): ProductFormValues {
  return {
    name: product.name,
    slug: product.slug,
    brand: product.brand,
    model: product.model,
    category: categoryCode(product.category) ?? '',
    condition: conditionCode(product.condition) ?? '',
    summary: product.summary,
    description: product.description,
    price: product.priceVnd === undefined ? '' : formatVnd(product.priceVnd),
    specifications: product.specifications.map(({ label, value }) => ({ label, value })),
  }
}

/** Trimmed request fields; call only after validation has passed. */
export function productFields(values: ProductFormValues): MessageInitShape<typeof ProductFieldsSchema> {
  return {
    name: values.name.trim(),
    slug: values.slug.trim(),
    brand: values.brand.trim(),
    model: values.model.trim(),
    category: values.category ? CATEGORY_CODES[values.category] : ProductCategory.UNSPECIFIED,
    condition: values.condition ? CONDITION_CODES[values.condition] : ProductCondition.UNSPECIFIED,
    summary: values.summary.trim(),
    description: values.description.trim(),
    priceVnd: parsePrice(values.price) ?? undefined,
    specifications: values.specifications
      .map(({ label, value }) => ({ label: label.trim(), value: value.trim() }))
      .filter(({ label, value }) => label || value),
  }
}
