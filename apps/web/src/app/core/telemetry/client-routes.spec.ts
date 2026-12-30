import { readFileSync } from 'node:fs'
import type { Routes } from '@angular/router'
import { describe, expect, it } from 'vitest'
import { routes } from '../../app.routes'
import { STAFF_ROUTES } from '../../staff.routes'

/**
 * Every page as routeTemplate() names it: the paths from the root to a route that shows a component of its own. A
 * redirect shows none.
 */
function templates(children: Routes, parent = ''): string[] {
  return children.flatMap((route) => {
    if (route.redirectTo) return []
    const path = route.path ? `${parent}/${route.path}` : parent
    if (route.loadChildren) return templates(STAFF_ROUTES, path)
    return route.children ? templates(route.children, path) : [path || '/']
  })
}

describe('the routes the server knows', () => {
  it('are the routes of the application', () => {
    const source = readFileSync('../../src/Vietstar.Server/ClientRoutes.cs', 'utf8')
    const list = /Templates = FrozenSet\.ToFrozenSet\(\s*\[([^\]]+)\]/.exec(source)?.[1] ?? ''
    const known = [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1])
    expect(new Set(known)).toEqual(new Set(templates(routes)))
  })
})
