import { adminMenu, expect, login, test } from './fixtures'

test.describe('engine page', () => {
  test('shows the version, the disks and the database', async ({ admin, page }) => {
    await login(page, admin)

    await adminMenu(page).click()
    const counted = page.waitForResponse(
      (response) =>
        response.url().includes('/api/logs/count') && response.url().includes('every=day'),
    )
    await page.getByRole('menuitem', { name: 'Engine' }).click()

    expect((await counted).status()).toBe(200)
    await expect(page).toHaveURL(/\/engine$/)
    await expect(page.getByText(/Version \d/)).toBeVisible()
    const disks = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Disks' }) })
    await expect(disks.getByRole('progressbar').first()).toBeVisible()
    await expect(page.getByText(/Size: \d/)).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Records' })).toBeVisible()
  })
})
