import { type Code, ConnectError, type ConnectRouter } from '@connectrpc/connect'
import { ProductCategory, ProductCondition, ProductStatus } from '@vietstar/api-client/catalog'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { SiteSettingsService } from '@vietstar/api-client/catalog/site'
import { UserStatus } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { UserService } from '@vietstar/api-client/identity/users'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { InventoryService } from '@vietstar/api-client/operations/inventory'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { SystemService } from '@vietstar/api-client/system'
import { P } from '../app/core/identity/permissions'
import { menuFixture, menuLists, Q1 } from './operations-menu'
import { currentUser } from './render-app'

const PRODUCT = {
  id: 'p-1',
  slug: 'may-xay-ek43',
  name: 'Máy xay EK43',
  category: ProductCategory.GRINDER,
  condition: ProductCondition.USED,
  status: ProductStatus.DRAFT,
  priceVnd: 128_000_000n,
  version: 1n,
  images: [{ id: 'img-1', position: 0, altText: 'Mặt trước', width: 1600, height: 1200 }],
}
const USER = {
  id: 'u-2',
  username: 'thu.kho',
  email: 'thu.kho@example.test',
  displayName: 'Thủ kho',
  status: UserStatus.ACTIVE,
  version: 4n,
}
const ROLE = { id: 'r-1', name: 'Kho', description: '', permissionCodes: [P.usersRead, P.productsRead], version: 3n }
const CONTACT = { companyName: 'Vietstar', address: '1 Lê Lợi', version: 3n }
const SUGAR = { id: 'g-1', name: 'Đường', baseUnit: BaseUnit.GRAM, active: true, packUnits: [] }

/**
 * Every service the forms use. An answer to a save holds what was sent, with the next version; the reads go on answering
 * with the record before it, so a form cannot rely on a read to know that it was saved.
 * With a `refusal` every save is answered with that code instead, or with the one it gives for that save. `held` keeps the
 * answers to the saves back until it is resolved.
 */
export const staffForms =
  (refusal?: Code | (() => Code | undefined), held?: Promise<void>) =>
  (router: ConnectRouter): void => {
    const save =
      <I, O>(answer: (request: I) => O) =>
      async (request: I): Promise<O> => {
        await held
        const code = typeof refusal === 'function' ? refusal() : refusal
        if (code !== undefined) throw new ConnectError('refused', code)
        return answer(request)
      }
    const me = currentUser(Object.values(P))
    const codes = [P.productsRead, P.productsUpdate, P.usersRead]
    router.service(AuthService, {
      getCurrentUser: () => me,
      updateMyProfile: save((request) => ({ user: { ...me.user, displayName: request.displayName, version: 2n } })),
    })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    router.service(ProductService, {
      getProduct: () => ({ product: PRODUCT }),
      listProducts: () => ({ products: [] }),
      createProduct: save(() => ({ product: PRODUCT })),
      uploadProductImage: save(() => ({ product: PRODUCT })),
      updateProduct: save(({ fields }) => ({ product: { ...PRODUCT, slug: fields?.slug, priceVnd: fields?.priceVnd, version: 2n } })),
    })
    router.service(PublicCatalogService, { getSiteContact: () => ({ contact: CONTACT }) })
    router.service(SiteSettingsService, {
      updateSiteContact: save(({ companyName, address }) => ({ contact: { ...CONTACT, companyName, address, version: 4n } })),
    })
    router.service(UserService, {
      getUser: () => ({ user: USER }),
      listUsers: () => ({ users: [] }),
      createUser: save(() => ({ user: USER })),
      updateUser: save(({ email, displayName }) => ({ user: { ...USER, email, displayName, version: 5n } })),
    })
    router.service(PermissionService, {
      listPermissions: () => ({ permissions: codes.map((code) => ({ code, description: '' })) }),
      listPermissionGrants: () => ({ grants: [] }),
    })
    router.service(RoleService, {
      getRole: () => ({ role: ROLE }),
      listRoles: () => ({ roles: [ROLE, { ...ROLE, id: 'r-2', name: 'Kiểm kê' }] }),
      listRoleAssignments: () => ({ assignments: [] }),
      createRole: save(({ name }) => ({ role: { ...ROLE, name } })),
      updateRole: save(({ name, permissionCodes }) => ({ role: { ...ROLE, name, permissionCodes, version: 4n } })),
      assignRole: save(() => ({})),
      deleteRole: () => ({}),
    })
    router.service(BranchService, {
      listBranches: () => ({ branches: [Q1] }),
      listTables: () => ({ tables: [] }),
      createTable: save(() => ({})),
      createBranch: save(() => ({ branch: Q1 })),
      updateBranch: save(({ name, address }) => ({ branch: { ...Q1, name, address, version: 2n } })),
    })
    router.service(MenuService, {
      getMenu: menuFixture,
      ...menuLists(),
      createMenuItem: save(() => ({})),
      setItemModifierGroups: save(() => ({ item: menuFixture().items[0] })),
      updateMenuItem: save(({ name }) => ({ item: { ...menuFixture().items[0], name, version: 5n } })),
      createModifierGroup: save(() => ({})),
      updateModifierGroup: save(({ name }) => ({ group: { ...menuFixture().modifierGroups[0], name, version: 3n } })),
    })
    router.service(InventoryService, {
      listIngredients: () => ({ ingredients: [SUGAR] }),
      listStockBalances: () => ({ balances: [] }),
      receiveStock: save(() => ({ movement: { id: 'mv-1' } })),
    })
  }
