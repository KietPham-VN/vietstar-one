import type { MessageInitShape } from '@bufbuild/protobuf'
import { GrantSource, ScopeKind } from '@vietstar/api-client/identity'
import { AuthService, type GetCurrentUserResponseSchema } from '@vietstar/api-client/identity/auth'
import { SystemService } from '@vietstar/api-client/system'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  currentUser,
  findBy,
  hasText,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
  renderApp,
  tableByCaption,
  texts,
} from '../../../../testing/render-app'
import { roleNameLabel } from '../../../core/identity/labels'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const GLOBAL = { kind: ScopeKind.GLOBAL }

describe('role names', () => {
  it('shows the built-in Administrator role in Vietnamese and other roles as named', () => {
    expect(roleNameLabel('Administrator')).toBe('Quản trị viên')
    expect(roleNameLabel('Kho')).toBe('Kho')
    expect(roleNameLabel('')).toBe('')
  })
})

describe('profile page', () => {
  it('names the source of each effective permission', async () => {
    const { user, csrfToken } = currentUser([])
    const me: MessageInitShape<typeof GetCurrentUserResponseSchema> = {
      user,
      csrfToken,
      permissions: [
        { code: P.usersRead, scope: GLOBAL, source: GrantSource.ROLE, sourceId: 'r-admin', sourceName: 'Administrator' },
        { code: P.rolesRead, scope: GLOBAL, source: GrantSource.ROLE, sourceId: 'r-kho', sourceName: 'Kho' },
        { code: P.auditRead, scope: GLOBAL, source: GrantSource.DIRECT, sourceId: 'g-1' },
      ],
    }
    const app = await renderApp('/profile', (router) => {
      router.service(AuthService, { getCurrentUser: () => me })
      router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    })
    const table = await findBy(app, () => tableByCaption(app.root, 'Quyền hiệu lực'))
    expect(texts(table, 'tbody vs-source-badge nz-tag')).toEqual(['Vai trò', 'Vai trò', 'Cấp trực tiếp'])
    expect(texts(table, 'tbody vs-source-badge span')).toEqual(['Quản trị viên', 'Kho'])
    expect(hasText(table, 'Administrator')).toBe(false)
  })
})
