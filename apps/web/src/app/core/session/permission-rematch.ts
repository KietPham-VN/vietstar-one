import { effect, inject, untracked } from '@angular/core'
import { Router } from '@angular/router'
import type { EffectivePermission } from '@vietstar/api-client/identity'
import { QueryClient } from '../query/query-client'
import { CurrentUser } from './current-user'

/**
 * For a frame around staff pages (the shell, the POS frame): when the user's permissions change (an access change, a
 * successful retry after an error), drops what was read with the old ones and matches the address again, so the page's
 * guard decides anew. A reload that returns the same permissions (after creating a role, say) does not, or it would
 * cancel the navigation the page has just started. Without a user (the session ended) the expiry handling leads to
 * sign-in instead. Call in an injection context.
 */
export function rematchOnPermissionChange(): void {
  const currentUser = inject(CurrentUser)
  const router = inject(Router)
  const queries = inject(QueryClient)
  let known = untracked(() => permissionKey(currentUser.value()?.permissions))
  effect(() => {
    const state = currentUser.value()
    const key = permissionKey(state?.permissions)
    if (!state || key === known) return
    known = key
    untracked(() => {
      queries.accessChanged()
      void router.navigateByUrl(router.url, { onSameUrlNavigation: 'reload', replaceUrl: true })
    })
  })
}

/** The permissions as a comparable value: code and scope, in a stable order. */
function permissionKey(permissions: readonly EffectivePermission[] | undefined): string | undefined {
  return permissions
    ?.map((p) => `${p.code} ${p.scope?.kind ?? ''} ${p.scope?.resourceType ?? ''} ${p.scope?.resourceId ?? ''}`)
    .sort()
    .join('\n')
}
