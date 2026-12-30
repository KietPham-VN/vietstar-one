import { afterNextRender, DestroyRef, ElementRef, inject, Injector } from '@angular/core'

/** The room the sticky top bar takes, with some air: a field above this line is not in view. */
const TOP = 80

/** The control of the first field marked as wrong, else the alert that says why the form was refused. */
function firstMistake(form: HTMLElement): HTMLElement | null {
  const wrong = form.querySelector<HTMLElement>('[aria-invalid="true"]')
  if (!wrong) return form.querySelector<HTMLElement>('vs-error-alert, p[role="alert"]')
  // A picker marks itself, around its text field.
  return wrong.matches('input, select, textarea') ? wrong : wrong.querySelector<HTMLElement>('input, select, textarea')
}

/**
 * For a component's form, its first one, after each submit: brings the first mistake into view and gives it the focus, whether the form found it, the
 * server named it (`TakenValue`) or only an alert says it. A long form keeps its button far from both. Nothing happens
 * without a mistake, or once the form is gone. Call in the injection context of the component that shows the form.
 */
export function injectFocusMistake(): () => void {
  const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement
  const injector = inject(Injector)
  const destroyRef = inject(DestroyRef)
  const focus = () => {
    const mistake = firstMistake(host.querySelector('form') ?? host)
    if (!mistake) return
    if (!mistake.matches('input, select, textarea')) mistake.tabIndex = -1
    mistake.focus({ preventScroll: true })
    const field = mistake.closest('vs-form-field') ?? mistake
    const { top, bottom } = field.getBoundingClientRect()
    if (top < TOP || bottom > window.innerHeight) field.scrollIntoView({ block: 'center' })
  }
  return () => {
    // The mistakes are marked with the next rendering.
    if (!destroyRef.destroyed) afterNextRender({ read: focus }, { injector })
  }
}
