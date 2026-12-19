import type { MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { GrantSource, ScopeKind } from '@vietstar/api-client/identity'
import { AuthService, type GetCurrentUserResponseSchema, type UpdateMyProfileRequest } from '@vietstar/api-client/identity/auth'
import { SystemService } from '@vietstar/api-client/system'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  byText,
  click,
  currentUser,
  fieldByLabel,
  findBy,
  hasText,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
  renderApp,
  tableByCaption,
  texts,
  type,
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

describe('editing the display name', () => {
  /** A backend whose GetCurrentUser follows the saved name, recording each UpdateMyProfile. */
  async function renderProfile(fail?: Code) {
    const me = currentUser([])
    const saved: UpdateMyProfileRequest[] = []
    const app = await renderApp('/profile', (router) => {
      router.service(AuthService, {
        getCurrentUser: () => me,
        updateMyProfile: (request) => {
          saved.push(request)
          if (fail !== undefined) throw new ConnectError('refused', fail)
          me.user = { ...me.user, displayName: request.displayName, version: request.expectedVersion + 1n }
          return { user: me.user }
        },
      })
      router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    })
    const edit = await findBy(app, () => byText(app.root, 'button', 'Sửa tên hiển thị'))
    return { app, saved, edit }
  }

  it('saves a trimmed name at the loaded version and shows it', async () => {
    const { app, saved, edit } = await renderProfile()
    expect(hasText(app.root, 'Liên hệ quản trị viên để đổi email.')).toBe(true)
    await click(app, edit)
    const input = fieldByLabel(app.root, 'Tên hiển thị')
    expect(document.activeElement).toBe(input)
    expect((input as HTMLInputElement).value).toBe('Admin')
    await type(app, input, '  Nguyễn Văn An  ')
    await click(app, byText(app.root, 'button', 'Lưu'))
    await findBy(app, () => byText(app.root, 'button', 'Sửa tên hiển thị'))
    expect(saved.map((r) => [r.expectedVersion, r.displayName])).toEqual([[1n, 'Nguyễn Văn An']])
    await findBy(app, () => {
      if (!hasText(app.root, 'Nguyễn Văn An')) throw new Error('name not shown yet')
    })
  })

  it('refuses an empty name without calling the server', async () => {
    const { app, saved, edit } = await renderProfile()
    await click(app, edit)
    await type(app, fieldByLabel(app.root, 'Tên hiển thị'), '   ')
    await click(app, byText(app.root, 'button', 'Lưu'))
    expect(texts(app.root, '[role="alert"]')).toContain('Vui lòng nhập trường này.')
    expect(saved).toEqual([])
  })

  it('keeps the edit and explains a refused save; Hủy restores the view', async () => {
    const { app, saved, edit } = await renderProfile(Code.Aborted)
    await click(app, edit)
    await type(app, fieldByLabel(app.root, 'Tên hiển thị'), 'An')
    await click(app, byText(app.root, 'button', 'Lưu'))
    expect(saved).toHaveLength(1)
    expect((fieldByLabel(app.root, 'Tên hiển thị') as HTMLInputElement).value).toBe('An')
    expect(app.root.querySelector('vs-error-alert')).not.toBeNull()
    await click(app, byText(app.root, 'button', 'Hủy'))
    const back = byText(app.root, 'button', 'Sửa tên hiển thị')
    await findBy(app, () => {
      if (document.activeElement !== back) throw new Error('focus not back yet')
    })
    expect(app.root.querySelector('#profile-display-name')).toBeNull()
  })
})
