import {
  ChangeDetectionStrategy,
  Component,
  computed,
  type ElementRef,
  inject,
  input,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core'
import { form, FormField, maxLength, submit, validate } from '@angular/forms/signals'
import { LucideArrowDown, LucideArrowUp, LucideTrash, LucideUpload } from '@lucide/angular'
import type { Product, ProductImage } from '@vietstar/api-client/catalog'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzMessageService } from 'ng-zorro-antd/message'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { UPLOAD_TIMEOUT_MS } from '../../../core/api/transport'
import { ACCEPTED_IMAGE_TYPES, MAX_PHOTOS, MAX_UPLOAD_BYTES } from '../../../core/catalog/catalog'
import { formatFileSize } from '../../../core/format/format'
import { IdempotencyKey } from '../../../core/forms/idempotency'
import { askBeforeLeaving, askBeforeLeavingEntry } from '../../../core/forms/unsaved-changes'
import { injectMutation } from '../../../core/query/query'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { ConfirmDialog, ConfirmTarget } from '../../../shared/ui/confirm-dialog'
import { injectFocusMistake } from '../../../shared/ui/focus-mistake'
import { describedBy, FormFieldFrame, shownError } from '../../../shared/ui/form-field'
import { Hint } from '../../../shared/ui/hint'
import { Panel } from '../../../shared/ui/page-header'
import { EmptyState } from '../../../shared/ui/states'
import { injectStoreProduct } from './store-product'

const ACCEPTED: readonly string[] = ACCEPTED_IMAGE_TYPES

/** Why a chosen file cannot be uploaded, if it cannot. */
export function fileProblem(file: { type: string; size: number }): string | null {
  if (!ACCEPTED.includes(file.type)) return 'Chỉ nhận ảnh JPEG, PNG hoặc WebP.'
  if (file.size > MAX_UPLOAD_BYTES) return 'Ảnh vượt quá 10 MB.'
  return null
}

@Component({
  selector: 'vs-photo-upload-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // A block, so the photo list's spacing (space-y-4 on the parent) applies to it.
  host: { class: 'block' },
  imports: [FormField, LucideUpload, NzButtonModule, NzInputModule, ErrorAlert, FormFieldFrame, Panel],
  template: `
    <vs-panel title="Tải ảnh lên">
      <form novalidate [attr.aria-busy]="busy()" (submit)="$event.preventDefault(); save()">
        <div class="space-y-4 p-4">
          @if (full()) {
            <p class="text-body-md text-muted">Đã đạt giới hạn 12 ảnh.</p>
          }
          @if (upload.error()) {
            <vs-error-alert [error]="upload.error()" />
          }
          <fieldset class="grid gap-4 sm:grid-cols-2" [disabled]="full() || busy()">
            <vs-form-field label="Tệp ảnh" for="photo-file" [required]="true" [error]="fileError()" [hint]="fileHint()">
              <input
                #fileInput
                id="photo-file"
                type="file"
                [accept]="accept"
                (change)="choose(fileInput.files?.item(0) ?? null)"
                [attr.aria-invalid]="!!fileError()"
                [attr.aria-describedby]="describedBy('photo-file', fileError(), fileHint())"
                class="block w-full cursor-pointer rounded-sm border border-border-strong bg-surface text-body-md text-foreground file:mr-3 file:h-9 file:cursor-pointer file:border-0 file:border-r file:border-border file:bg-surface-subtle file:px-3 file:text-label-lg file:text-foreground"
              />
            </vs-form-field>
            <vs-form-field label="Mô tả ảnh" for="photo-alt" hint="Mô tả ngắn nội dung ảnh cho người dùng trình đọc màn hình.">
              <input nz-input id="photo-alt" aria-describedby="photo-alt-hint" [formField]="model.altText" />
            </vs-form-field>
          </fieldset>
          <div class="flex flex-wrap items-center gap-3">
            <button nz-button nzType="primary" type="submit" [disabled]="full() || busy()" [nzLoading]="busy()">
              <svg lucideUpload class="size-4" aria-hidden="true"></svg>{{ busy() ? 'Đang tải ảnh…' : 'Tải ảnh lên' }}
            </button>
            <!-- Indeterminate: the button's spinner shows activity, this line announces it. -->
            <p role="status" aria-live="polite" class="text-body-md text-muted">{{ busyMessage() }}</p>
          </div>
        </div>
      </form>
    </vs-panel>
  `,
})
export class PhotoUploadForm {
  readonly product = input.required<Product>()
  private readonly notify = inject(NzMessageService)
  private readonly store = injectStoreProduct()
  private readonly idempotency = new IdempotencyKey()
  private readonly fileInput = viewChild<ElementRef<HTMLInputElement>>('fileInput')
  protected readonly upload = injectMutation(ProductService.method.uploadProductImage)
  protected readonly accept = ACCEPTED_IMAGE_TYPES.join(',')
  protected readonly describedBy = describedBy
  private readonly focusMistake = injectFocusMistake()
  private readonly values = signal<{ file: File | null; altText: string }>({ file: null, altText: '' })
  protected readonly model = form(this.values, (path) => {
    validate(path.file, ({ value }) => {
      const file = value()
      const problem = file ? fileProblem(file) : 'Vui lòng chọn một tệp ảnh.'
      return problem ? { kind: 'invalid', message: problem } : undefined
    })
    maxLength(path.altText, 200)
  })
  protected readonly busy = () => this.model().submitting()
  protected readonly fileError = () => shownError(this.model.file())
  protected readonly full = computed(() => this.product().images.length >= MAX_PHOTOS)
  private readonly details = computed(() => {
    const file = this.values().file
    return file ? { name: file.name, size: formatFileSize(file.size) } : null
  })
  protected readonly fileHint = computed(() => {
    const details = this.details()
    return details && !this.fileError() ? `Đã chọn ${details.name} (${details.size}).` : undefined
  })
  protected readonly busyMessage = computed(() => {
    const details = this.details()
    return this.busy() && details ? `Đang tải lên ${details.name} (${details.size}). Ảnh lớn có thể mất đến hai phút.` : ''
  })

  constructor() {
    askBeforeLeavingEntry(this.values)
  }

  /** A chosen file is checked at once (type and size); a missing one only on submit. */
  protected choose(next: File | null): void {
    const field = this.model.file()
    field.value.set(next)
    if (next) field.markAsTouched()
  }

  protected save(): void {
    void submit(this.model, () => this.send()).then(this.focusMistake)
  }

  private async send(): Promise<undefined> {
    const { file, altText: rawAltText } = this.values()
    if (!file) return undefined
    const product = this.product()
    const altText = rawAltText.trim()
    const fingerprint = `${product.id}|${product.version.toString()}|${file.name}|${file.size}|${file.lastModified}|${altText}`
    try {
      const response = await this.idempotency.run(fingerprint, async (idempotencyKey) =>
        this.upload.mutate(
          {
            productId: product.id,
            expectedVersion: product.version,
            content: new Uint8Array(await file.arrayBuffer()),
            altText,
            idempotencyKey,
          },
          { timeoutMs: UPLOAD_TIMEOUT_MS },
        ),
      )
      this.store(response.product)
      this.notify.success('Đã tải ảnh lên.')
      this.model().reset({ file: null, altText: '' })
      const input = this.fileInput()?.nativeElement
      if (input) input.value = ''
    } catch {
      // Shown by the error alert; a retry of the same file reuses the idempotency key.
    }
    return undefined
  }
}

@Component({
  selector: 'vs-alt-text-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormField, NzButtonModule, NzInputModule, ErrorAlert, FormFieldFrame],
  template: `
    @if (editable()) {
      <form novalidate class="space-y-2" (submit)="$event.preventDefault(); save()">
        <div class="flex flex-wrap items-end gap-2">
          <vs-form-field class="min-w-48 flex-1" [label]="'Mô tả ảnh ' + (index() + 1)" [for]="id()">
            <input nz-input [id]="id()" [formField]="model" />
          </vs-form-field>
          <button nz-button type="submit" [disabled]="!changed()" [nzLoading]="model().submitting()">Lưu mô tả</button>
        </div>
        @if (update.error()) {
          <vs-error-alert [error]="update.error()" />
        }
      </form>
    } @else if (image().altText) {
      <p class="text-body-md text-foreground">{{ image().altText }}</p>
    }
  `,
})
export class AltTextForm {
  readonly product = input.required<Product>()
  readonly image = input.required<ProductImage>()
  readonly index = input.required<number>()
  readonly editable = input.required<boolean>()
  private readonly store = injectStoreProduct()
  private readonly focusMistake = injectFocusMistake()
  protected readonly update = injectMutation(ProductService.method.updateProductImage)
  /** A new saved caption (or another image) replaces the edit, as the legacy form's key did. */
  private readonly value = linkedSignal(() => this.image().altText)
  protected readonly model = form(this.value, (path) => {
    maxLength(path, 200)
  })
  protected readonly id = computed(() => `photo-alt-${this.image().id}`)
  protected readonly changed = computed(() => this.value().trim() !== this.image().altText)

  constructor() {
    askBeforeLeaving(this.changed)
  }

  protected save(): void {
    void submit(this.model, async () => {
      const product = this.product()
      try {
        const response = await this.update.mutate({
          productId: product.id,
          expectedVersion: product.version,
          imageId: this.image().id,
          altText: this.value().trim(),
        })
        this.store(response.product)
      } catch {
        // Shown by the error alert.
      }
      return undefined
    }).then(this.focusMistake)
  }
}

/** Upload, caption, order and delete product photographs. The first photo is the cover. */
@Component({
  selector: 'vs-product-photos',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    LucideArrowDown,
    LucideArrowUp,
    LucideTrash,
    NzButtonModule,
    NzTagModule,
    ErrorAlert,
    Hint,
    ConfirmDialog,
    Panel,
    EmptyState,
    PhotoUploadForm,
    AltTextForm,
  ],
  host: { class: 'block space-y-4' },
  template: `
    @if (editable()) {
      <vs-photo-upload-form [product]="product()" />
    }
    <vs-panel
      title="Ảnh sản phẩm"
      description="Ảnh đầu tiên là ảnh đại diện. Tối đa 12 ảnh JPEG, PNG hoặc WebP, mỗi ảnh tối đa 10 MB và tối thiểu 200 × 200 px."
    >
      @if (reorder.error()) {
        <div class="px-4 pt-3"><vs-error-alert [error]="reorder.error()" /></div>
      }
      @if (product().images.length === 0) {
        <vs-empty-state
          title="Chưa có ảnh nào"
          [description]="editable() ? 'Tải ảnh lên để có thể hiển thị sản phẩm trên website.' : undefined"
        />
      } @else {
        <ol class="divide-y divide-border">
          @for (image of product().images; track image.id; let i = $index, last = $last) {
            <li class="flex flex-wrap items-start gap-2 px-4 py-3 sm:flex-nowrap sm:gap-4">
              <img
                [src]="image.thumbnailUrl"
                [alt]="image.altText"
                class="aspect-4/3 w-32 shrink-0 rounded-sm border border-border bg-surface-subtle object-cover"
              />
              <!-- On a phone below the photo and its buttons, over the whole width. -->
              <div class="min-w-0 flex-1 space-y-2 max-sm:order-last max-sm:basis-full">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-label-lg text-foreground">Ảnh {{ i + 1 }}</span>
                  @if (i === 0) {
                    <nz-tag nzColor="green">Ảnh đại diện</nz-tag>
                  }
                  <span class="text-body-sm whitespace-nowrap text-muted tabular-nums">{{ image.width }} × {{ image.height }} px</span>
                </div>
                <vs-alt-text-form [product]="product()" [image]="image" [index]="i" [editable]="editable()" />
              </div>
              @if (editable()) {
                <div class="flex shrink-0 gap-1 max-sm:ml-auto">
                  <button
                    nz-button
                    nzType="text"
                    type="button"
                    vsHint
                    [attr.aria-label]="'Chuyển ảnh ' + (i + 1) + ' lên trước'"
                    [disabled]="i === 0 || reorder.isPending()"
                    (click)="move(i, -1)"
                  >
                    <svg lucideArrowUp class="size-4" aria-hidden="true"></svg>
                  </button>
                  <button
                    nz-button
                    nzType="text"
                    type="button"
                    vsHint
                    [attr.aria-label]="'Chuyển ảnh ' + (i + 1) + ' ra sau'"
                    [disabled]="last || reorder.isPending()"
                    (click)="move(i, 1)"
                  >
                    <svg lucideArrowDown class="size-4" aria-hidden="true"></svg>
                  </button>
                  <button
                    nz-button
                    nzType="text"
                    type="button"
                    vsHint
                    [attr.aria-label]="'Xóa ảnh ' + (i + 1)"
                    (click)="removing.open(image)"
                  >
                    <svg lucideTrash class="size-4" aria-hidden="true"></svg>
                  </button>
                </div>
              }
            </li>
          }
        </ol>
      }
    </vs-panel>
    <vs-confirm-dialog
      [open]="removing.isOpen()"
      title="Xóa ảnh?"
      description="Ảnh sẽ bị xóa vĩnh viễn khỏi kho lưu trữ."
      confirmLabel="Xóa"
      [destructive]="true"
      [pending]="remove.isPending()"
      [error]="remove.error()"
      (confirm)="confirmRemove()"
      (closed)="removing.close(); remove.reset()"
    >
      @if (removing.target(); as image) {
        <img [src]="image.thumbnailUrl" [alt]="image.altText" class="aspect-4/3 w-40 rounded-sm border border-border object-cover" />
      }
    </vs-confirm-dialog>
  `,
})
export class ProductPhotos {
  readonly product = input.required<Product>()
  readonly editable = input.required<boolean>()
  private readonly notify = inject(NzMessageService)
  private readonly store = injectStoreProduct()
  protected readonly reorder = injectMutation(ProductService.method.reorderProductImages)
  protected readonly remove = injectMutation(ProductService.method.deleteProductImage)
  protected readonly removing = new ConfirmTarget<ProductImage>()

  protected async move(index: number, offset: -1 | 1): Promise<void> {
    const product = this.product()
    const order = product.images.map((image) => image.id)
    const [moved] = order.splice(index, 1)
    if (moved === undefined) return
    order.splice(index + offset, 0, moved)
    try {
      const response = await this.reorder.mutate({ productId: product.id, expectedVersion: product.version, imageIds: order })
      this.store(response.product)
    } catch {
      // Shown by the error alert.
    }
  }

  protected async confirmRemove(): Promise<void> {
    const image = this.removing.target()
    if (!image) return
    const product = this.product()
    try {
      const response = await this.remove.mutate({ productId: product.id, expectedVersion: product.version, imageId: image.id })
      this.store(response.product)
      this.notify.success('Đã xóa ảnh.')
      this.removing.close()
    } catch {
      // Shown in the dialog.
    }
  }
}
