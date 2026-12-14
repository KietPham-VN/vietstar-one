import { computed, Injectable, signal } from '@angular/core'
import type { EffectivePermission, User } from '@vietstar/api-client/identity'
import { hasGlobalPermission, type PermissionCode } from '../identity/permissions'

export interface CurrentUserState {
  user: User
  permissions: readonly EffectivePermission[]
}

/**
 * The signed-in user as the authenticated shell loaded it (GetCurrentUser).
 * Permission checks here are UX only; the server authorizes every call.
 */
@Injectable({ providedIn: 'root' })
export class CurrentUser {
  private readonly state = signal<CurrentUserState | null>(null)
  readonly value = this.state.asReadonly()
  readonly user = computed(() => this.state()?.user)
  readonly permissions = computed(() => this.state()?.permissions ?? [])

  set(state: CurrentUserState | null): void {
    this.state.set(state)
  }

  can(code: PermissionCode): boolean {
    return hasGlobalPermission(this.permissions(), code)
  }
}
