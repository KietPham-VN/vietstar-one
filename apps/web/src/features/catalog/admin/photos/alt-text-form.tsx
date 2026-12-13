import { useMutation } from '@connectrpc/connect-query'
import type { Product, ProductImage } from '@vietstar/api-client/catalog'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { Button, Input } from '@vietstar/ui'
import { useState } from 'react'
import { ErrorAlert } from '../../../../components/error-alert'
import { FormField } from '../../../../components/form-field'
import { useStoreProduct } from '../use-store-product'

export function AltTextForm({
  product,
  image,
  index,
  editable,
}: {
  product: Product
  image: ProductImage
  index: number
  editable: boolean
}) {
  const store = useStoreProduct()
  const update = useMutation(ProductService.method.updateProductImage)
  const [value, setValue] = useState(image.altText)
  const id = `photo-alt-${image.id}`
  const changed = value.trim() !== image.altText

  if (!editable) return image.altText ? <p className="text-body-md text-foreground">{image.altText}</p> : null

  return (
    <form
      noValidate
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault()
        void update
          .mutateAsync({ productId: product.id, expectedVersion: product.version, imageId: image.id, altText: value.trim() })
          .then((response) => store(response.product))
          .catch(() => undefined)
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <FormField id={id} label={`${'Mô tả ảnh (alt)'} (${index + 1})`} className="min-w-48 flex-1">
          <Input id={id} maxLength={200} value={value} onChange={(e) => setValue(e.target.value)} />
        </FormField>
        <Button type="submit" variant="secondary" disabled={!changed} loading={update.isPending}>
          Lưu mô tả
        </Button>
      </div>
      {update.error && <ErrorAlert error={update.error} />}
    </form>
  )
}
