import { inject, Injectable, signal } from '@angular/core'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { P } from '../../../core/identity/permissions'
import { injectQuery } from '../../../core/query/query'
import { CurrentUser } from '../../../core/session/current-user'

/**
 * The branch list and the permission catalog of one access screen, loaded once for every scope label, scope field
 * and permission form on it. Each of them used to own its query, so a table of ten branch-scoped grants sent ten
 * identical `ListBranches` calls. A page provides this (`providers: [AccessLookups]`); nothing is requested until a
 * part of the page asks for it.
 */
@Injectable()
export class AccessLookups {
  private readonly currentUser = inject(CurrentUser)
  private readonly branchesWanted = signal(false)
  private readonly permissionsWanted = signal(false)

  /** Every branch, for a user who may list them; otherwise the query stays disabled. */
  readonly branches = injectQuery(() =>
    this.branchesWanted() && this.currentUser.can(P.branchesRead) ? { method: BranchService.method.listBranches, input: {} } : null,
  )

  /** The permission catalog. */
  readonly permissions = injectQuery(() =>
    this.permissionsWanted() ? { method: PermissionService.method.listPermissions, input: {} } : null,
  )

  /** Whether the user may list branches at all. */
  readonly mayListBranches = () => this.currentUser.can(P.branchesRead)

  /** Starts loading the branch list, once. Not to be called while a template or a computed value is evaluated. */
  needBranches(): void {
    this.branchesWanted.set(true)
  }

  /** Starts loading the permission catalog, once. */
  needPermissions(): void {
    this.permissionsWanted.set(true)
  }
}

/**
 * The page's lookups, or the component's own where no page provides them (a component used alone still works, it
 * only shares nothing).
 */
export function injectAccessLookups(): AccessLookups {
  return inject(AccessLookups, { optional: true }) ?? new AccessLookups()
}

/** The permission catalog of the page, loading from now on. */
export function injectPermissionCatalog(): AccessLookups['permissions'] {
  const lookups = injectAccessLookups()
  lookups.needPermissions()
  return lookups.permissions
}
