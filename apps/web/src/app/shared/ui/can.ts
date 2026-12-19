import { Directive, effect, inject, input, TemplateRef, ViewContainerRef } from '@angular/core'
import { CurrentUser } from '../../core/session/current-user'
import type { PermissionCode } from '../../core/identity/permissions'

/**
 * Renders its content only when the signed-in user holds `permission` (at
 * Global, or at some branch for a branch permission; see `CurrentUser.can`):
 * `<button *vsCan="P.usersWrite">`. UX only; the server authorizes
 * every call, and an action the user may not take is hidden, never shown as
 * working.
 */
@Directive({ selector: '[vsCan]' })
export class Can {
  private readonly currentUser = inject(CurrentUser)
  private readonly template = inject(TemplateRef)
  private readonly container = inject(ViewContainerRef)
  readonly vsCan = input.required<PermissionCode | readonly PermissionCode[]>()
  private shown = false

  constructor() {
    effect(() => {
      const wanted = this.vsCan()
      const codes: readonly PermissionCode[] = typeof wanted === 'string' ? [wanted] : wanted
      const allowed = codes.every((code) => this.currentUser.can(code))
      if (allowed && !this.shown) this.container.createEmbeddedView(this.template)
      else if (!allowed && this.shown) this.container.clear()
      this.shown = allowed
    })
  }
}
