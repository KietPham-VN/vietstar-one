import { afterRenderEffect, ElementRef, inject, type Signal } from '@angular/core'

/** Tells assistive technology about a mistake in a picker's text field: NG-ZORRO's pickers have no inputs for it. */
export function describePickerField(invalid: Signal<boolean>, describedBy: Signal<string | null>): void {
  const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement
  afterRenderEffect(() => {
    const field = host.querySelector('input')
    field?.setAttribute('aria-invalid', String(invalid()))
    const description = describedBy()
    if (description) field?.setAttribute('aria-describedby', description)
    else field?.removeAttribute('aria-describedby')
  })
}
