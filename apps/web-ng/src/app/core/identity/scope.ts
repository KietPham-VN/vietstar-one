import { ScopeKind } from '@vietstar/api-client/identity'

export interface ScopeValue {
  kind: ScopeKind
  resourceId: string
  resourceType: string
}

/** Assignment and grant forms default to the global scope. */
export const GLOBAL_SCOPE: ScopeValue = { kind: ScopeKind.GLOBAL, resourceId: '', resourceType: '' }

export function toScopeInit(value: ScopeValue) {
  return value.kind === ScopeKind.GLOBAL
    ? { kind: ScopeKind.GLOBAL }
    : { kind: value.kind, resourceId: value.resourceId.trim(), resourceType: value.resourceType.trim() }
}
