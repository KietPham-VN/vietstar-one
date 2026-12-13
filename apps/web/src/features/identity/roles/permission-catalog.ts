import type { TFunction } from 'i18next'

/** A permission code split into its group (`identity.users`) and action (`read`). */
export interface ParsedCode {
  code: string
  group: string
  action: string
}

export function parseCode(code: string): ParsedCode {
  const at = code.lastIndexOf('.')
  return at > 0 ? { code, group: code.slice(0, at), action: code.slice(at + 1) } : { code, group: code, action: code }
}

export interface PermissionMatrix {
  groups: string[]
  actions: string[]
  /** `${group}|${action}` → permission code */
  cells: Map<string, string>
}

/** Builds rows (groups) and columns (actions) from the server catalog, in catalog order. */
export function buildMatrix(codes: readonly string[]): PermissionMatrix {
  const groups: string[] = []
  const actions: string[] = []
  const cells = new Map<string, string>()
  for (const code of codes) {
    const { group, action } = parseCode(code)
    if (!groups.includes(group)) groups.push(group)
    if (!actions.includes(action)) actions.push(action)
    cells.set(`${group}|${action}`, code)
  }
  return { groups, actions, cells }
}

/** One matrix row: the group's codes and how many of them `selected` holds. */
export interface GroupRow {
  group: string
  codes: string[]
  /** The group checkbox: all, none, or some of its codes. */
  state: boolean | 'indeterminate'
}

export function groupRows(matrix: PermissionMatrix, selected: ReadonlySet<string>): GroupRow[] {
  return matrix.groups.map((group) => {
    const codes = matrix.actions.map((a) => matrix.cells.get(`${group}|${a}`)).filter((c): c is string => Boolean(c))
    const held = codes.filter((c) => selected.has(c)).length
    return { group, codes, state: held === 0 ? false : held === codes.length ? true : 'indeterminate' }
  })
}

/** `value` with `codes` added (`on`) or removed, in first-seen order. */
export function toggleCodes(value: readonly string[], codes: readonly string[], on: boolean): string[] {
  const next = new Set(value)
  for (const code of codes) {
    if (on) next.add(code)
    else next.delete(code)
  }
  return [...next]
}

const GROUP_KEYS = {
  'identity.users': 'ui.groups.users',
  'identity.roles': 'ui.groups.roles',
  'identity.permissions': 'ui.groups.permissions',
  'identity.sessions': 'ui.groups.sessions',
  'identity.audit': 'ui.groups.audit',
  'catalog.products': 'ui.groups.catalogProducts',
  'catalog.photos': 'ui.groups.catalogPhotos',
  'catalog.site': 'ui.groups.catalogSite',
} as const

const ACTION_KEYS = {
  read: 'ui.actions.read',
  create: 'ui.actions.create',
  update: 'ui.actions.update',
  delete: 'ui.actions.delete',
  disable: 'ui.actions.disable',
  assign: 'ui.actions.assign',
  grant: 'ui.actions.grant',
  revoke: 'ui.actions.revoke',
  publish: 'ui.actions.publish',
  archive: 'ui.actions.archive',
  manage: 'ui.actions.manage',
} as const

/** Translated group label; codes outside the known catalog show their raw group. */
export function groupLabel(group: string, t: TFunction): string {
  const key = GROUP_KEYS[group as keyof typeof GROUP_KEYS]
  return key ? t(key) : group
}

export function actionLabel(action: string, t: TFunction): string {
  const key = ACTION_KEYS[action as keyof typeof ACTION_KEYS]
  return key ? t(key) : action
}
