import type { Page } from '@playwright/test'
import { check } from './a11y'
import { createActivatedUser, expect, expectDashboard, signIn, test, uniqueUsername } from './support'
import { expectInLine } from './visual/layout'

// The 06.2 demonstration S2 (vietstar-docs:plan-06-2, section 10): the Owner creates two branches, makes a role
// from the "Nhân viên kho" template and assigns it at branch A only. The employee works at A without any Global grant
// and is refused at B, even by address. A branch change shows its values before and after in the operational audit
// trail, and removing the assignment ends the access on the next request.

const suffix = Math.random().toString(36).slice(2, 7).toUpperCase()
const A = { code: `A${suffix}`, name: `Chi nhánh A ${suffix}` }
const B = { code: `B${suffix}`, name: `Chi nhánh B ${suffix}` }

async function createBranch(page: Page, branch: { code: string; name: string }): Promise<void> {
  await page.goto('/operations/branches/new')
  await page.getByLabel('Mã chi nhánh').fill(branch.code)
  await page.getByLabel('Tên chi nhánh').fill(branch.name)
  await page.getByLabel('Địa chỉ').fill('1 Lê Lợi, Quận 1, TP. Hồ Chí Minh')
  await page.getByRole('button', { name: 'Tạo chi nhánh' }).click()
  await expect(page).toHaveURL(new RegExp(`/operations/branches/${branch.code}$`))
}

test.describe.configure({ mode: 'serial' })

test('a branch-scoped role works at its branch only, and branch changes are audited', async ({ adminPage: page, browser }) => {
  test.setTimeout(240_000)
  await createBranch(page, A)
  await createBranch(page, B)

  // A role from the template, with its minimum permissions; nothing is saved until "Tạo vai trò".
  const roleName = uniqueUsername('e2e-kho')
  await page.goto('/admin/roles/new')
  await page.getByRole('button', { name: 'Nhân viên kho' }).click()
  await expect(page.getByLabel('Kho: Xem', { exact: true })).toBeChecked()
  await expect(page.getByLabel('Chi nhánh: Quản lý', { exact: true })).not.toBeChecked()
  await page.getByLabel('Tên', { exact: true }).fill(roleName)
  await check(page, 'operations-role-template')
  const matrix = page.getByRole('table', { name: 'Ma trận phân quyền' })
  await expectInLine('x', {
    heading: matrix.getByRole('columnheader', { name: 'Tạo', exact: true }),
    box: matrix.getByRole('checkbox', { name: 'Người dùng: Tạo', exact: true }),
    // "Kho" has no "Tạo"; the group's own column comes first.
    dash: matrix
      .getByRole('row', { name: /^Chọn tất cả quyền của nhóm Kho / })
      .locator('td')
      .nth(2)
      .getByText('—'),
  })
  await page.getByRole('button', { name: 'Tạo vai trò' }).click()
  await expect(page.getByText('Đã tạo vai trò.')).toBeVisible()
  await expect(page).toHaveURL(/\/admin\/roles\/(?!new$)[^/]+$/)

  // Assigned at branch A.
  const user = await createActivatedUser(page, browser, 'e2e-branch')
  await page.goto(`/admin/users/${user.id}`)
  await page.getByRole('tab', { name: 'Vai trò & quyền trực tiếp' }).click()
  const assign = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Gán vai trò' }) })
  await assign.getByLabel('Vai trò', { exact: true }).selectOption({ label: roleName })
  // A role for a branch is not assigned everywhere unless that is chosen.
  await expect(assign.getByLabel('Phạm vi')).toHaveValue('')
  await assign.getByLabel('Phạm vi').selectOption({ label: 'Chi nhánh' })
  await assign.getByLabel('Chi nhánh', { exact: true }).selectOption({ label: `${A.code} · ${A.name}` })
  await check(page, 'operations-branch-assignment')
  await assign.getByRole('button', { name: 'Gán vai trò' }).click()
  await expect(page.getByText('Đã gán vai trò.')).toBeVisible()
  const assignment = page.getByRole('row').filter({ has: page.getByRole('link', { name: roleName }) })
  await expect(assignment).toContainText(`${A.code} · ${A.name}`)

  // The employee: stock at A is chosen for them; B is neither offered nor readable by address.
  const context = await browser.newContext()
  const staff = await context.newPage()
  await signIn(staff, user.username, user.password)
  await expectDashboard(staff)
  await staff.goto('/operations/stock')
  const picker = staff.getByLabel('Chi nhánh', { exact: true })
  await expect(picker).toHaveValue(A.code)
  await expect(picker.locator('option', { hasText: B.code })).toHaveCount(0)
  await expect(staff.getByRole('main').getByRole('link', { name: 'Nhập kho' })).toBeVisible()
  await check(staff, 'operations-stock-branch-employee')
  await staff.goto(`/operations/stock?branch=${B.code}`)
  await expect(staff.getByText(`Không thể làm việc tại chi nhánh ${B.code}`)).toBeVisible()
  await check(staff, 'operations-stock-other-branch')
  await staff.goto(`/operations/stock/receive?branch=${B.code}`)
  await expect(staff.getByText(`Không thể nhập kho tại chi nhánh ${B.code}`)).toBeVisible()
  await staff.goto('/operations/branches/new')
  await expect(staff.getByTestId('permission-denied')).toBeVisible()

  // The Owner renames A; the audit trail shows the name before and after.
  await page.goto(`/operations/branches/${A.code}`)
  const renamed = `${A.name} mới`
  await page.getByLabel('Tên chi nhánh').fill(renamed)
  await check(page, 'operations-branch-settings')
  await expectInLine('y', { code: page.getByLabel('Mã bàn mới'), add: page.getByRole('button', { name: 'Thêm bàn' }) })
  await page.getByRole('button', { name: 'Lưu thay đổi' }).click()
  await expect(page.getByText('Đã lưu thông tin chi nhánh.')).toBeVisible()

  // B has no shift or order: it can be deactivated, then reactivated.
  await page.goto(`/operations/branches/${B.code}`)
  await page.getByRole('button', { name: 'Ngừng hoạt động' }).click()
  const dialog = page.getByRole('alertdialog')
  await dialog.getByRole('button', { name: 'Ngừng hoạt động' }).click()
  await expect(page.getByText('Đã ngừng hoạt động chi nhánh.')).toBeVisible()
  await page.getByRole('button', { name: 'Kích hoạt lại' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Kích hoạt lại' }).click()
  await expect(page.getByText('Đã kích hoạt lại chi nhánh.')).toBeVisible()

  await page.goto(`/operations/audit?branch=${A.code}&action=operations.branch.updated`)
  const record = page.getByRole('row').filter({ hasText: 'Sửa chi nhánh' }).first()
  await expect(record).toContainText(`${A.name} → ${renamed}`)
  // The whole detail opens below the record.
  await record.getByRole('button', { name: /^Chi tiết/ }).click()
  await expect(record.getByRole('button', { name: /^Thu gọn/ })).toHaveAttribute('aria-expanded', 'true')
  await check(page, 'operations-audit')

  // Removing the assignment ends the access on the employee's next request.
  await page.goto(`/admin/users/${user.id}`)
  await page.getByRole('tab', { name: 'Vai trò & quyền trực tiếp' }).click()
  await page
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name: roleName }) })
    .getByRole('button', { name: 'Gỡ' })
    .click()
  const confirm = page.getByRole('alertdialog')
  await confirm.getByRole('button', { name: 'Gỡ' }).click()
  await expect(confirm).toHaveCount(0)
  await staff.goto('/operations/stock')
  await expect(staff.getByTestId('permission-denied')).toBeVisible()
  await context.close()
})
